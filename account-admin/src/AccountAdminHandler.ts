import { timingSafeEqual } from 'node:crypto';
import type {
  AccountLoginStorage,
  AuxiliaryStrategy,
  DataAccessor,
  IdentifierStrategy,
  JsonInteractionHandlerInput,
  JsonRepresentation,
  PasswordStore,
  PodStore,
  ReadWriteLocker,
  ResourceIdentifier,
  ResourceStore,
  WebIdStore,
} from '@solid/community-server';
import {
  BadRequestHttpError,
  ConflictHttpError,
  createErrorMessage,
  ensureTrailingSlash,
  ForbiddenHttpError,
  getLoggerFor,
  isContainerIdentifier,
  isSystemError,
  JsonInteractionHandler,
  NotFoundHttpError,
  PIM,
  RDF,
  toCanonicalUriPath,
} from '@solid/community-server';

/** One account as the admin tools show it. */
export interface AccountSummary {
  accountId: string;
  emails: string[];
  pods: string[];
  webIds: string[];
}

/** What deleting it would take, pod by pod, and why the server refuses, if it does. */
export interface AccountCheck extends AccountSummary {
  contents: { pod: string; found: boolean; resources: number }[];
  refused?: string;
}

/**
 * Lists the server's accounts and deletes one with its pods, for whoever
 * runs a command on the server itself. Stock CSS can do neither (7.3.0: its
 * account API deletes a login, a WebID link, client credentials and a pod
 * owner, nothing more, and lists only the caller's own), so a pod name once
 * taken stayed taken and the right to erasure could not be honoured. Decided
 * in solid-kit ADR 012; kept small and upstream-shaped so it can be offered
 * to CSS and dropped from the image the release CSS has its own.
 *
 * POST `{ "token": "...", "action": "list" }` or
 * POST `{ "token": "...", "action": "delete", "email": "..." }` (or `accountId`).
 * "check" instead of "delete" says what a deletion would do and changes nothing.
 *
 * WHO MAY: whoever can read the token, i.e. has a shell on the server. The
 * token is random, written at every start by start/admins.js into this
 * component's config and into a file only the container's user can read;
 * the admin TUI (start/admin.js, run with `docker compose exec`) reads it
 * there. Until 7.3.0-4's first draft this was a list of login emails
 * (ADMIN_EMAILS), dropped before release: stock CSS never verifies a login's
 * email, so a listed address nobody had signed up with yet made whoever took
 * it first an admin, and ssh already says who runs the server.
 *
 * Never deleted: a pod that holds, or lies inside, something that is not the
 * account's. With folder pods every other pod, and CSS's own `.internal/`, is
 * inside the root pod, and a test account was found owning that one (issue
 * 80). Every pod is checked before the first deletion; one problem is a 409.
 *
 * Deletion order, and why:
 * 1. Each pod's resources are deleted depth first through the resource store,
 *    so CSS takes the locks, removes auxiliary resources and sends the
 *    notifications, as it would for a DELETE request.
 * 2. The pod root is then removed through the data accessor, under the write
 *    lock. The store refuses it: "Cannot delete a root storage container"
 *    (DataAccessorBasedStore.deleteResource, Solid protocol §5.4), and with
 *    subdomain pods every pod root is one (with folder pods too: the root is
 *    marked pim:Storage). Leaving it would keep the name taken:
 *    GeneratedPodManager.createPod answers 409 while anything is at the base.
 * 3. Last, `delete('account', id)` on the account storage. The account is the
 *    root record of that storage, so this removes its logins, pods, WebID
 *    links and client credentials in one go, and updates their indexes (the
 *    stock 30-minute clean-up of accounts without a login uses the same call).
 *    If anything above fails, the account is still there and the call can be
 *    run again.
 *
 * Not here: the connector's identities.json lives outside CSS. The answer
 * lists the WebIDs and pods that went, and scripts/admin.sh removes the
 * connector's agents for them.
 */
export class AccountAdminHandler extends JsonInteractionHandler {
  protected readonly logger = getLoggerFor(this);

  private readonly accountStorage: AccountLoginStorage<Record<string, never>>;
  private readonly passwordStore: PasswordStore;
  private readonly podStore: PodStore;
  private readonly webIdStore: WebIdStore;
  private readonly store: ResourceStore;
  private readonly accessor: DataAccessor;
  private readonly auxiliaryStrategy: AuxiliaryStrategy;
  private readonly locker: ReadWriteLocker;
  private readonly token: Buffer;
  private readonly baseUrl: string;
  private readonly identifierStrategy: IdentifierStrategy;
  private readonly accountsContainer: ResourceIdentifier;

  /**
   * @param accountStorage - The account storage (urn:solid-server:default:AccountStorage).
   * @param passwordStore - Finds an account's logins, and an account by login.
   * @param podStore - Finds an account's pods.
   * @param webIdStore - Finds an account's WebID links.
   * @param store - The resource store, for everything below a pod root.
   * @param accessor - The backend's data accessor, for the pod root itself.
   * @param auxiliaryStrategy - Tells which children the store removes with their subject.
   * @param locker - The resource locker the store uses.
   * @param token - The secret a caller must send. Shorter than 32 characters: every call is refused.
   * @param baseUrl - The server's base URL, where CSS keeps its internal storage (`.internal/`).
   * @param identifierStrategy - Tells which URLs this server serves.
   */
  public constructor(
    accountStorage: AccountLoginStorage<Record<string, never>>,
    passwordStore: PasswordStore,
    podStore: PodStore,
    webIdStore: WebIdStore,
    store: ResourceStore,
    accessor: DataAccessor,
    auxiliaryStrategy: AuxiliaryStrategy,
    locker: ReadWriteLocker,
    token: string,
    baseUrl: string,
    identifierStrategy: IdentifierStrategy,
  ) {
    super();
    this.accountStorage = accountStorage;
    this.passwordStore = passwordStore;
    this.podStore = podStore;
    this.webIdStore = webIdStore;
    this.store = store;
    this.accessor = accessor;
    this.auxiliaryStrategy = auxiliaryStrategy;
    this.locker = locker;
    this.baseUrl = baseUrl;
    this.identifierStrategy = identifierStrategy;
    this.token = Buffer.from(token ?? '');
    // Where config/storage/key-value/resource-store.json (JsonResourceStorage,
    // container /.internal/) and identity/handler/storage/default.json
    // (ContainerPathStorage, /accounts/data/) put one document per account.
    this.accountsContainer = { path: new URL('.internal/accounts/data/', baseUrl).href };
  }

  public async handle({ json }: JsonInteractionHandlerInput): Promise<JsonRepresentation> {
    const input = (json ?? {}) as { token?: unknown; action?: unknown; email?: unknown; accountId?: unknown };
    this.checkToken(input.token);
    if (input.action === 'list') {
      return { json: { accounts: await this.list() } as never };
    }
    if (input.action === 'check') {
      return { json: { check: await this.check(await this.findTarget(input)) } as never };
    }
    if (input.action === 'delete') {
      const deleted = await this.delete(await this.findTarget(input));
      return { json: { deleted } as never };
    }
    throw new BadRequestHttpError('"action" is "list", "check" or "delete".');
  }

  private checkToken(sent: unknown): void {
    const given = Buffer.from(typeof sent === 'string' ? sent : '');
    // A short or missing configured token refuses everyone: an image started
    // without start/admins.js must not answer to an empty token.
    if (this.token.length < 32 || given.length !== this.token.length || !timingSafeEqual(given, this.token)) {
      this.logger.warn('Refused an account admin call without the right token');
      throw new ForbiddenHttpError('Account administration is done from the server itself (scripts/admin.sh).');
    }
  }

  private async list(): Promise<AccountSummary[]> {
    const accounts: AccountSummary[] = [];
    for (const id of await this.accountIds()) {
      accounts.push(await this.summary(id));
    }
    return accounts;
  }

  private async accountIds(): Promise<string[]> {
    // NOT accountStorage.entries('account'). That walks every document under
    // CSS's /.internal/ through the resource store, the lock files included
    // (they live in the same container), and on 7.3.0 it stalled until "Lock
    // expired after 6000ms" and the server exited (first CI run of the admin
    // tool, 2026-11-03). Stock CSS never calls it while serving requests.
    // Instead: the names in the accounts folder, read through the data
    // accessor (a directory listing, no lock), each confirmed by the account
    // storage itself.
    const ids: string[] = [];
    try {
      for await (const metadata of this.accessor.getChildren(this.accountsContainer)) {
        const id = decodeURIComponent(metadata.identifier.value.slice(this.accountsContainer.path.length));
        if (id && !id.includes('/') && await this.accountStorage.has('account', id)) {
          ids.push(id);
        }
      }
    } catch (error: unknown) {
      // No account was ever made: the folder does not exist yet.
      if (!NotFoundHttpError.isInstance(error)) {
        throw error;
      }
    }
    return ids;
  }

  private async summary(accountId: string): Promise<AccountSummary> {
    return {
      accountId,
      emails: (await this.passwordStore.findByAccount(accountId)).map((login): string => login.email),
      pods: (await this.podStore.findPods(accountId)).map((pod): string => pod.baseUrl),
      webIds: (await this.webIdStore.findLinks(accountId)).map((link): string => link.webId),
    };
  }

  private async findTarget({ email, accountId }: { email?: unknown; accountId?: unknown }): Promise<string> {
    if (typeof email === 'string' && email.length > 0) {
      const login = await this.passwordStore.findByEmail(email.trim().toLowerCase());
      if (!login) {
        throw new NotFoundHttpError(`No account has the login ${email}.`);
      }
      return login.accountId;
    }
    if (typeof accountId === 'string' && accountId.length > 0) {
      // Accounts without a login exist (sign-up left halfway, removed by
      // stock after 30 minutes): the id is the only way to name them.
      if (!await this.accountStorage.has('account', accountId)) {
        throw new NotFoundHttpError(`No account ${accountId}.`);
      }
      return accountId;
    }
    throw new BadRequestHttpError('Say which account: "email" or "accountId".');
  }

  private async check(accountId: string): Promise<AccountCheck> {
    const summary = await this.summary(accountId);
    const own = summary.pods.map(comparable);
    const others = own.length > 0 ? await this.otherPods(accountId) : new Map<string, string>();
    const contents: AccountCheck['contents'] = [];
    const problems: string[] = [];
    for (const pod of summary.pods) {
      const root = { path: ensureTrailingSlash(pod) };
      if (!this.identifierStrategy.supportsIdentifier(root)) {
        // The accessor says "not found" for these: the account would go and its data stay.
        problems.push(`${pod} is not an address of this server (did its base URL change?)`);
        continue;
      }
      const { found, resources, storages } = await this.measure(root);
      contents.push({ pod, found, resources });
      const at = comparable(pod);
      if (comparable(this.baseUrl).startsWith(at)) {
        problems.push(`${pod} is the server's base URL, everything is under it`);
      }
      // Each ends in a slash, so whole segments are compared: /ann/ does not hold /anna/.
      const foreign = [ ...others ].filter(([ other ]): boolean => other.startsWith(at) || at.startsWith(other))
        .map(([ , name ]): string => name);
      // A pod whose account is gone has no record, but its metadata still says it is one.
      foreign.push(...storages.filter((path): boolean => !own.includes(comparable(path)) && !others.has(comparable(path)))
        .map((path): string => `${path} (no account)`));
      if (foreign.length > 0) {
        problems.push(`${pod} holds, or lies inside, pods that are not this account's: ` +
          `${foreign.slice(0, 10).join(', ')}${foreign.length > 10 ? ` and ${foreign.length - 10} more` : ''}`);
      }
    }
    return { ...summary, contents, ...problems.length > 0 && { refused: problems.join('; ') }};
  }

  /** Every other account's pods: comparable address -> what to call it. Refuses if one account cannot be read. */
  private async otherPods(accountId: string): Promise<Map<string, string>> {
    const others = new Map<string, string>();
    try {
      const ids = await this.accountIds();
      if (!ids.includes(accountId)) {
        throw new NotFoundHttpError('the accounts folder does not list this one');
      }
      for (const id of ids.filter((other): boolean => other !== accountId)) {
        for (const { baseUrl } of await this.podStore.findPods(id)) {
          others.set(comparable(baseUrl), `${baseUrl} (account ${id})`);
        }
      }
    } catch (error: unknown) {
      throw new ConflictHttpError(`The other accounts cannot all be read: ${createErrorMessage(error)}`);
    }
    return others;
  }

  /** Counts folders and documents (not their .acl and .meta), and finds the pod roots among them, itself included. */
  private async measure(root: ResourceIdentifier): Promise<{ found: boolean; resources: number; storages: string[] }> {
    const total = { found: false, resources: 0, storages: [] as string[] };
    try {
      const types = (await this.accessor.getMetadata(root)).getAll(RDF.terms.type);
      total.found = true;
      total.storages = types.some((type): boolean => type.value === PIM.Storage) ? [ root.path ] : [];
    } catch (error: unknown) {
      throwUnlessGone(error);
    }
    for (const child of await this.listChildren(root)) {
      const inner = isContainerIdentifier(child) ? await this.measure(child) : { resources: 0, storages: []};
      total.resources += 1 + inner.resources;
      total.storages.push(...inner.storages);
    }
    return total;
  }

  private async delete(accountId: string): Promise<AccountSummary> {
    const { contents, refused, ...summary } = await this.check(accountId);
    if (refused) {
      throw new ConflictHttpError(`Account ${accountId} is not deleted: ${refused}.`);
    }
    // Innermost first: the store refuses to delete a pod root met inside another pod.
    const depth = (pod: string): number => comparable(pod).length;
    for (const pod of [ ...summary.pods ].sort((left, right): number => depth(right) - depth(left))) {
      await this.deletePod({ path: ensureTrailingSlash(pod) });
    }
    // Without its account, a pod made meanwhile would keep its name taken for good.
    if ((await this.podStore.findPods(accountId)).length > summary.pods.length) {
      throw new ConflictHttpError(`Account ${accountId} got a new pod during its deletion: run it again.`);
    }
    await this.accountStorage.delete('account', accountId);
    this.logger.info(`Deleted account ${accountId} (${summary.emails.join(', ') || 'no login'}), ` +
      `pods ${summary.pods.join(', ') || 'none'}`);
    return summary;
  }

  private async deletePod(root: ResourceIdentifier): Promise<void> {
    for (const child of await this.listChildren(root)) {
      await this.deleteTree(child);
    }
    await this.locker.withWriteLock(root, async(): Promise<void> => {
      try {
        // A container's deletion takes its folder and everything left in it
        // (the root's .acl and .meta), FileDataAccessor 7.3.0.
        await this.accessor.deleteResource(root);
      } catch (error: unknown) {
        if (!NotFoundHttpError.isInstance(error)) {
          throw error;
        }
      }
    });
  }

  private async deleteTree(identifier: ResourceIdentifier): Promise<void> {
    if (isContainerIdentifier(identifier)) {
      for (const child of await this.listChildren(identifier)) {
        await this.deleteTree(child);
      }
    }
    try {
      await this.store.deleteResource(identifier);
    } catch (error: unknown) {
      // Gone already: an auxiliary resource the store removed with its
      // subject, or a resource someone else deleted meanwhile.
      if (!NotFoundHttpError.isInstance(error)) {
        throw error;
      }
    }
  }

  /**
   * The children worth deleting one by one: auxiliary resources (.acl, .meta)
   * go with their subject, and the store refuses a .meta outright.
   */
  private async listChildren(container: ResourceIdentifier): Promise<ResourceIdentifier[]> {
    const children: ResourceIdentifier[] = [];
    try {
      for await (const metadata of this.accessor.getChildren(container)) {
        const child = { path: metadata.identifier.value };
        if (!this.auxiliaryStrategy.isAuxiliaryIdentifier(child)) {
          children.push(child);
        }
      }
    } catch (error: unknown) {
      // No folder, nothing to delete: an account must not outlive its pod's folder (issue 80).
      throwUnlessGone(error);
    }
    // Listed first, deleted after: a folder is not changed under its iterator.
    return children;
  }
}

/** Not found, in CSS's words or the file system's (FileDataAccessor.getChildren). No permission or a bad disk is not. */
function throwUnlessGone(error: unknown): void {
  if (!NotFoundHttpError.isInstance(error) && !(isSystemError(error) && error.code === 'ENOENT')) {
    throw error;
  }
}

/**
 * One form for all spellings of a pod's address (host case, default port,
 * percent-encoding, slashes), for comparing only. No scheme: a server moved
 * from http to https serves the same folders.
 */
function comparable(url: string): string {
  const { host, pathname } = new URL(url);
  return host + ensureTrailingSlash(toCanonicalUriPath(pathname.replaceAll(/\/+/gu, '/')));
}
