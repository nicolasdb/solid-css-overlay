import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  CookieStore,
  EmailSender,
  ExpiringStorage,
  HttpHandlerInput,
  PodStore,
  ResourceStore,
  TargetExtractor,
} from '@solid/community-server';
import {
  getLoggerFor,
  HttpHandler,
  NotFoundHttpError,
  NotImplementedHttpError,
} from '@solid/community-server';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MAX_BODY = 4096;
const MAX_QUADS = 10_000;
/** Mails one address may be sent per day, whoever asks: nobody is written to again and again. */
const PER_ADDRESS = 3;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
// solid-kit ADR 006: the vocabulary, and the namespace documents used before it.
const COLLECTIVE_TYPES = [
  'https://w3id.org/solid-collective/vocab#Collective',
  'https://pod.nicolasdb.eu/hyperscope/vocab#Collective',
];
/** The names a collective's description has at the root of its pod (solid-kit ADR 006 §10). */
const ENTRY_FILES = [ 'collective.ttl', 'config.ttl' ];
// The rule of CSS's own sign-in and "forgot password" forms (yup's email()),
// plus a dot in the domain: an address they refuse could be invited
// and never sign up. It also holds no space, quote, comma, parenthesis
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
  /** The instance's backoffice, ending in a slash: where the mail sends the person. */
  backofficeUrl: string;
  /** Origins of the backoffices that may call with the account cookie. */
  allowedOrigins: string[];
  /** Invitations one account may send per hour, whatever pods it owns. */
  perHour: number;
  /** Invitations the whole server may send per day, whatever the accounts. */
  perDay: number;
  targetExtractor: TargetExtractor;
  cookieStore: CookieStore;
  podStore: PodStore;
  /** Reads the collective's description, as the server itself. */
  resourceStore: ResourceStore;
  /** When the recent invitations went out: kept on disk, so a restart does not empty the limits. */
  limitStorage: ExpiringStorage<string, number[]>;
  templateEngine: MailTemplate;
  emailSender: EmailSender;
}

interface Limit {
  name: 'account' | 'address' | 'server';
  key: string;
  max: number;
  window: number;
}

/** Nodemailer could not find, reach or sign in to the mail server. */
function neverSent(error: unknown): boolean {
  const { code, syscall, timeoutType, errors } = (error ?? {}) as
    { code?: string; syscall?: string; timeoutType?: string; errors?: { syscall?: string }[] };
  return code === 'EDNS' || code === 'EAUTH' || syscall === 'connect' || timeoutType === 'CONNECT_TIMEOUT' ||
    // A host with several addresses, none of which answered.
    Boolean(errors?.length && errors.every((one): boolean => one.syscall === 'connect'));
}

class Refusal extends Error {
  public constructor(public readonly status: number, public readonly body: Record<string, string>) {
    super(body.error);
  }
}

/**
 * POST `{ "email", "collective" }` to `/.account/invite/`: the owner of a
 * collective, signed in on a backoffice of another origin, has the server
 * mail one person a link to the collective's invitation page.
 * Decided in docs/adr-drafts/invite-by-email.md.
 *
 * Answers: 202 `{}`, 400, 401, 403, 429 `{ "error": "account" | "address" |
 * "server" }` (which limit), 502 `{ "error": "mail" }`.
 *
 * NOTHING IS CREATED. No account, no pod, no WebID: the person makes those
 * on the backoffice's sign-up page, where they choose their username and
 * passphrase, or signs in there if they have an account. The mail holds the
 * same link the owner can copy by hand, with no token in it.
 *
 * NOTHING IS TOLD about the address. The server never looks up whether it has
 * an account, so the answer, the mail and the time taken cannot show it.
 *
 * WHO MAY: the account behind the `css-account` cookie, when the `collective`
 * URL is the description at the root of a pod it owns, and the file there
 * declares a collective. All of it is read from the server on every request,
 * never taken from the page. The request's Origin must be in
 * INVITE_CORS_ORIGINS (or absent, for a tool): the cookie is sent to the whole
 * site, so the allow-list is what keeps another pod's page from inviting in
 * its visitor's name.
 *
 * LIMITS: anyone who can sign up can make such a file, so limits hold the
 * mail back: per account (by hour and by day), per address written to, and
 * for the server.
 */
export class InviteHandler extends HttpHandler {
  protected readonly logger = getLoggerFor(this);

  private readonly args: InviteHandlerArgs;
  private readonly route: string;
  /** The last change to the limits: they are read then written, so one at a time. */
  private turn: Promise<unknown> = Promise.resolve();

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
    await this.checkIsCollective(collective);

    const limits: Limit[] = [
      { name: 'account', key: `account:${accountId}`, max: this.args.perHour, window: HOUR },
      // One account cannot use up the day of every other collective.
      { name: 'account', key: `account-day:${accountId}`, max: Math.ceil(this.args.perDay / 4), window: DAY },
      // Without the +tag, which reaches the same mailbox at most providers.
      { name: 'address', key: `address:${email.replace(/(?<=.)\+[^@]*(?=@)/u, '')}`, max: PER_ADDRESS, window: DAY },
      { name: 'server', key: 'server', max: this.args.perDay, window: DAY },
    ];
    const at = Date.now();
    await this.oneAtATime(async(): Promise<void> => this.take(limits, at));
    try {
      await this.mail(email, collective);
    } catch (error: unknown) {
      this.logger.error(`Invite mail failed: ${error instanceof Error ? error.message : String(error)}`);
      // The mail server was never reached, so only the hourly limit keeps the count. Any other failure
      // keeps all of them: a timeout can come after the mail was taken.
      if (neverSent(error)) {
        await this.oneAtATime(async(): Promise<void> => {
          for (const limit of limits.slice(1)) {
            await this.giveBack(limit, at);
          }
        });
      }
      throw new Refusal(502, { error: 'mail' });
    }
    this.logger.info(`Sent an invitation to ${collective}`);
    return [ 202, {}];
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

  /** A URL on this server, without credentials; shape only, ownership comes next. */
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
    url.hash = '';
    return url.href;
  }

  /** 403 unless this is the description at the root of a pod of this account. */
  private async checkOwner(accountId: string, collective: string): Promise<void> {
    const pods = await this.args.podStore.findPods(accountId);
    if (!pods.some((pod): boolean => ENTRY_FILES.some((name): boolean => collective === `${pod.baseUrl}${name}`))) {
      throw new Refusal(403, { error: 'not your collective' });
    }
  }

  /** 403 unless the file there declares a collective: a pod alone is not one. */
  private async checkIsCollective(collective: string): Promise<void> {
    let count = 0;
    try {
      const { data } = await this.args.resourceStore
        .getRepresentation({ path: collective }, { type: { 'internal/quads': 1 }});
      for await (const quad of data) {
        if (quad.predicate.value === RDF_TYPE && COLLECTIVE_TYPES.includes(quad.object.value)) {
          return;
        }
        count += 1;
        if (count > MAX_QUADS) {
          break;
        }
      }
    } catch (error: unknown) {
      if (!NotFoundHttpError.isInstance(error)) {
        this.logger.warn(`Invite: cannot read ${collective}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Refusal(403, { error: 'no collective there' });
  }

  private async oneAtATime(work: () => Promise<void>): Promise<void> {
    const mine = this.turn.then(work);
    this.turn = mine.catch((): void => {});
    return mine;
  }

  /** Counts this invitation against every limit, or against none and 429 when one is reached. */
  private async take(limits: Limit[], at: number): Promise<void> {
    const recent: number[][] = [];
    for (const limit of limits) {
      const times = await this.recent(limit, at);
      if (times.length >= limit.max) {
        throw new Refusal(429, { error: limit.name });
      }
      recent.push(times);
    }
    for (const [ i, limit ] of limits.entries()) {
      await this.args.limitStorage.set(this.key(limit), [ ...recent[i], at ], limit.window);
    }
  }

  private async giveBack(limit: Limit, at: number): Promise<void> {
    const times = await this.recent(limit, at);
    const i = times.indexOf(at);
    if (i >= 0) {
      times.splice(i, 1);
    }
    await this.args.limitStorage.set(this.key(limit), times, limit.window);
  }

  private async recent(limit: Limit, now: number): Promise<number[]> {
    const times = await this.args.limitStorage.get(this.key(limit)) ?? [];
    return times.filter((time): boolean => now - time < limit.window);
  }

  /** Hashed: it becomes a file name in the data volume, and no address is written there. */
  private key(limit: Limit): string {
    return createHash('sha256').update(limit.key).digest('hex');
  }

  private async mail(email: string, collective: string): Promise<void> {
    const link = new URL(this.args.backofficeUrl);
    link.searchParams.set('collective', collective);
    const contents = { link: link.href, collective, server: new URL(this.args.baseUrl).host };
    const html = await this.args.templateEngine.handleSafe({ contents });
    await this.args.emailSender.handleSafe({
      recipient: email,
      subject: 'You are invited to join a collective',
      text: `The people who run ${collective} invite you to join their collective.\n\n` +
        `Open the invitation:\n${contents.link}\n\n` +
        `There you choose a username and a passphrase, which makes your account and your own pod on ${contents.server}. ` +
        'If you already have an account, sign in instead. Then ask to join.\n\n' +
        'If you were not expecting this, ignore this mail: nothing has been created for you.',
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
