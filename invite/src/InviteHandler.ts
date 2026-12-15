import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AccountStore,
  CookieStore,
  EmailSender,
  ExpiringStorage,
  HttpHandlerInput,
  InteractionRoute,
  KeyValueStorage,
  PasswordStore,
  PodCreator,
  PodStore,
  TargetExtractor,
  WebIdStore,
} from '@solid/community-server';
import {
  getLoggerFor,
  HttpError,
  HttpHandler,
  NotImplementedHttpError,
} from '@solid/community-server';

const SEVEN_DAYS = 7 * 24 * 3600 * 1000;
const HOUR = 3600 * 1000;
const MAX_BODY = 4096;
const MAX_POD_TRIES = 100;
// The rule of CSS's own sign-in and "forgot password" forms (yup's email()),
// plus a dot in the domain: an address they refuse could get an account here
// and never sign in to it. It also holds no space, quote, comma, parenthesis
// or angle bracket, which keeps a header or another recipient out of the mail.
const LABEL = '[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?';
const EMAIL = new RegExp(`^[a-zA-Z0-9.!#$%&'*+/=?^_\`{|}~-]+@${LABEL}(?:\\.${LABEL})+$`, 'u');

/** A template engine, as far as this handler asks (the stock one is not a component the generator can name). */
export interface MailTemplate {
  handleSafe: (input: { contents: Record<string, unknown> }) => Promise<string>;
}

export interface InviteHandlerArgs {
  baseUrl: string;
  cookieName: string;
  /** Origins of the backoffices that may call with the account cookie. */
  allowedOrigins: string[];
  /** Invitations one account may send per hour, whatever pods it owns. */
  perHour: number;
  targetExtractor: TargetExtractor;
  cookieStore: CookieStore;
  accountStore: AccountStore;
  passwordStore: PasswordStore;
  podStore: PodStore;
  webIdStore: WebIdStore;
  podCreator: PodCreator;
  /** The stock reset-link records: the page that sets the password reads them. */
  forgotPasswordStorage: ExpiringStorage<string, string>;
  /** What a half-made invite needs to resume, by email address. */
  pendingStorage: KeyValueStorage<string, unknown>;
  templateEngine: MailTemplate;
  emailSender: EmailSender;
  resetRoute: InteractionRoute;
}

interface Pending {
  accountId: string;
  loginId: string;
}

class Refusal extends Error {
  public constructor(public readonly status: number, public readonly body: Record<string, string>) {
    super(body.error);
  }
}

/**
 * POST `{ "email", "collective" }` to `/.account/invite/`: the owner of a
 * collective, signed in on a backoffice of another origin, gives a person an
 * account, a login nobody knows the password of, and a pod, and the person
 * gets one mail with a link to choose a password. Stock CSS creates accounts
 * only for whoever types a password in its own pages, which a collective
 * owner cannot do for someone else without knowing that password.
 * Decided in docs/adr-drafts/invite-by-email.md.
 *
 * Answers: 201 `{ webId, pod }`, 400, 401, 403, 409 `{ "error": "exists" }`,
 * 429 per account per hour, 502 `{ "error": "mail" }` (retry resumes).
 *
 * WHO MAY: the account behind the `css-account` cookie, checked on every
 * request against the pods the account owns, never against anything the page
 * claims: the `collective` URL must lie inside one of those pods. What is
 * at that URL is not checked: anyone who could make a pod could make a
 * collective in it, so the hourly limit counts per account. The
 * request's Origin must be in INVITE_CORS_ORIGINS (or absent, for a tool);
 * the account cookie is then readable by that origin only because CSS sets
 * it for the whole site, so the allow-list is what keeps another pod's
 * page from inviting in its visitor's name.
 *
 * ORDER, and why: every refusal (401, 400, 403, 409, 429) comes before the
 * first write, so a refused request leaves nothing behind. Then account,
 * login, pod, token, mail. The invitee's address is remembered in
 * `pendingStorage` once the login exists: a failure after that (disk full,
 * SMTP down) leaves a marker, and the same invitation sent again resumes
 * where it stopped instead of answering 409 for a login nobody was mailed.
 * Without a marker an existing login is always 409. A marker whose login is
 * gone (the account was deleted) is dropped, and the invite starts afresh.
 *
 * THE LINK is the stock reset-password page's: the same record the "forgot
 * password" mail makes, written here with a 7-day life of its own, because
 * the stock 15 minutes suits someone who just asked and not a person
 * who finds the mail next week. One use, as the stock handler deletes the
 * record. Nobody ever sees the password the login was created with.
 */
export class InviteHandler extends HttpHandler {
  protected readonly logger = getLoggerFor(this);

  private readonly args: InviteHandlerArgs;
  private readonly route: string;
  private readonly sent = new Map<string, number[]>();
  private readonly running = new Set<string>();

  public constructor(args: InviteHandlerArgs) {
    super();
    this.args = args;
    this.route = `${args.baseUrl}.account/invite/`;
  }

  public async canHandle({ request }: HttpHandlerInput): Promise<void> {
    if (request.method !== 'POST') {
      throw new NotImplementedHttpError('Only POST is invited.');
    }
    const { path } = await this.args.targetExtractor.handleSafe({ request });
    if (path !== this.route) {
      throw new NotImplementedHttpError('Not the invite route.');
    }
  }

  public async handle({ request, response }: HttpHandlerInput): Promise<void> {
    const origin = request.headers.origin;
    if (origin !== undefined && !this.args.allowedOrigins.includes(origin)) {
      response.removeHeader('access-control-allow-origin');
      response.removeHeader('access-control-allow-credentials');
      return this.send(response, 403, { error: 'origin' });
    }
    if (origin !== undefined) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Credentials', 'true');
      response.setHeader('Vary', 'Origin');
    }
    try {
      const [ status, body ] = await this.invite(request);
      return this.send(response, status, body);
    } catch (error: unknown) {
      if (error instanceof Refusal) {
        return this.send(response, error.status, error.body);
      }
      this.logger.error(`Invite failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.send(response, 500, { error: 'failed' });
    }
  }

  private async invite(request: IncomingMessage): Promise<[number, Record<string, string>]> {
    const accountId = await this.accountOf(request);
    const { email, collective } = await this.parse(request);
    await this.checkOwner(accountId, collective);
    if (this.running.has(email)) {
      throw new Refusal(409, { error: 'exists' });
    }
    this.running.add(email);
    try {
      // Before the answer that tells an address has an account, so that asking is limited too.
      this.useQuota(accountId);
      const login = await this.args.passwordStore.findByEmail(email);
      let pending = await this.pendingOf(email);
      if (pending && pending.loginId !== login?.id) {
        await this.args.pendingStorage.delete(this.key(email));
        pending = undefined;
      }
      if (login && !pending) {
        throw new Refusal(409, { error: 'exists' });
      }
      return await this.make(email, collective, pending);
    } finally {
      this.running.delete(email);
    }
  }

  /** The account the cookie names, or 401. */
  private async accountOf(request: IncomingMessage): Promise<string> {
    const header = request.headers.cookie ?? '';
    const prefix = `${this.args.cookieName}=`;
    const cookie = header.split(';').map((part): string => part.trim())
      .find((part): boolean => part.startsWith(prefix))?.slice(prefix.length);
    const accountId = cookie ? await this.args.cookieStore.get(cookie) : undefined;
    if (!accountId) {
      throw new Refusal(401, { error: 'sign in' });
    }
    return accountId;
  }

  private async parse(request: IncomingMessage): Promise<{ email: string; collective: string }> {
    if (!/^application\/json\s*(;|$)/ui.test(request.headers['content-type'] ?? '')) {
      throw new Refusal(400, { error: 'send JSON' });
    }
    let json: unknown;
    try {
      json = JSON.parse(await this.readBody(request));
    } catch {
      throw new Refusal(400, { error: 'not JSON, or too long' });
    }
    const { email, collective } = (json ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || email.length > 254 || !EMAIL.test(email)) {
      throw new Refusal(400, { error: 'email' });
    }
    return { email: email.toLowerCase(), collective: this.checkCollective(collective) };
  }

  private async readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) {
        throw new Error('too long');
      }
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** An https URL on this server, without credentials; shape only, ownership comes next. */
  private checkCollective(value: unknown): string {
    const base = new URL(this.args.baseUrl);
    let url: URL;
    try {
      url = new URL(String(value));
    } catch {
      throw new Refusal(400, { error: 'collective' });
    }
    const here = url.host === base.host || url.host.endsWith(`.${base.host}`);
    if (typeof value !== 'string' || url.protocol !== base.protocol || url.username || url.password || !here) {
      throw new Refusal(400, { error: 'collective' });
    }
    return url.href;
  }

  /** 403 unless the collective lies in a pod of this account. */
  private async checkOwner(accountId: string, collective: string): Promise<void> {
    const pods = await this.args.podStore.findPods(accountId);
    // The root ends in a slash, so a pod "a.example/" does not hold "a.example.evil/".
    if (!pods.some((pod): boolean => collective.startsWith(pod.baseUrl))) {
      throw new Refusal(403, { error: 'not your collective' });
    }
  }

  /** Counts per account over a sliding hour; kept in memory, so a restart empties it. */
  private useQuota(accountId: string): void {
    const now = Date.now();
    const recent = (this.sent.get(accountId) ?? []).filter((time): boolean => now - time < HOUR);
    if (recent.length >= this.args.perHour) {
      this.sent.set(accountId, recent);
      throw new Refusal(429, { error: 'too many invitations this hour' });
    }
    recent.push(now);
    this.sent.set(accountId, recent);
  }

  /** The address, hashed: it becomes a file name in the data volume, and an address may hold any character. */
  private key(email: string): string {
    return createHash('sha256').update(email).digest('hex');
  }

  private async pendingOf(email: string): Promise<Pending | undefined> {
    return await this.args.pendingStorage.get(this.key(email)) as Pending | undefined;
  }

  private async make(email: string, collective: string, pending?: Pending): Promise<[number, Record<string, string>]> {
    const { passwordStore, accountStore } = this.args;
    let state = pending;
    if (!state) {
      const accountId = await accountStore.create();
      // The password is random and goes nowhere: only the link sets one.
      const loginId = await this.createLogin(email, accountId);
      state = { accountId, loginId };
      await this.args.pendingStorage.set(this.key(email), state);
    }
    const { podUrl, webId } = await this.podFor(email, state.accountId);

    const token = randomBytes(32).toString('base64url');
    await this.args.forgotPasswordStorage.set(token, state.loginId, SEVEN_DAYS);
    try {
      await this.mail(email, token, collective);
    } catch (error: unknown) {
      await this.args.forgotPasswordStorage.delete(token);
      this.logger.error(`Invite mail failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new Refusal(502, { error: 'mail' });
    }
    await this.args.pendingStorage.delete(this.key(email));
    this.logger.info(`Invited a new member to ${podUrl}`);
    return [ 201, { webId, pod: podUrl }];
  }

  private async createLogin(email: string, accountId: string): Promise<string> {
    const { passwordStore } = this.args;
    try {
      const loginId = await passwordStore.create(email, accountId, randomBytes(32).toString('base64url'));
      await passwordStore.confirmVerification(loginId);
      return loginId;
    } catch (error: unknown) {
      // Lost a race with a sign-up for the same address.
      if (error instanceof HttpError && error.statusCode === 400 && await passwordStore.findByEmail(email)) {
        throw new Refusal(409, { error: 'exists' });
      }
      throw error;
    }
  }

  /** The account's pod, made if there is none yet (a resumed invite already has one). */
  private async podFor(email: string, accountId: string): Promise<{ podUrl: string; webId: string }> {
    const [ existing ] = await this.args.podStore.findPods(accountId);
    if (existing) {
      const [ link ] = await this.args.webIdStore.findLinks(accountId);
      return { podUrl: existing.baseUrl, webId: link.webId };
    }
    const base = this.podName(email);
    for (let attempt = 1; attempt <= MAX_POD_TRIES; attempt++) {
      const suffix = attempt === 1 ? '' : String(attempt);
      const name = `${base.slice(0, 40 - suffix.length).replace(/-+$/u, '')}${suffix}`;
      try {
        const created = await this.args.podCreator.handleSafe({ accountId, name, settings: {}});
        return { podUrl: created.podUrl, webId: created.webId };
      } catch (error: unknown) {
        if (!this.nameRefused(error)) {
          throw error;
        }
      }
    }
    throw new Error('No free pod name');
  }

  /**
   * Whether another name could work: taken, or refused by the name guard. CSS
   * wraps every failure to make a pod in a 400 whose cause is the real one, so
   * a full disk is told from a taken name by that cause only.
   */
  private nameRefused(error: unknown): boolean {
    if (!(error instanceof HttpError)) {
      return false;
    }
    const cause = error.cause ?? error;
    return cause instanceof HttpError && [ 400, 409 ].includes(cause.statusCode);
  }

  /** The local part as a DNS label: letters and digits, single hyphens, at most 40. */
  private podName(email: string): string {
    const name = email.slice(0, email.lastIndexOf('@'))
      .toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
      .slice(0, 40)
      .replace(/-+$/u, '');
    return name || 'member';
  }

  private async mail(email: string, token: string, collective: string): Promise<void> {
    const resetLink = `${this.args.resetRoute.getPath()}?rid=${encodeURIComponent(token)}` +
      `&collective=${encodeURIComponent(collective)}`;
    const html = await this.args.templateEngine.handleSafe({ contents: { resetLink }});
    await this.args.emailSender.handleSafe({
      recipient: email,
      subject: 'Choose your password to join',
      text: `Someone who runs a collective on ${new URL(this.args.baseUrl).host} has made you an account.\n\n` +
        `Choose your password within 7 days:\n${resetLink}\n\n` +
        'If you were not expecting this, ignore this mail: nothing happens until you choose a password.',
      html,
    });
  }

  private send(response: ServerResponse, status: number, body: Record<string, string>): void {
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    response.end(JSON.stringify(body));
  }
}
