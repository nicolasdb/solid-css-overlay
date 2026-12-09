import type { JsonInteractionHandlerInput, JsonRepresentation, ProviderFactory } from '@solid/community-server';
import { ClientInfoHandler } from '@solid/community-server';

/**
 * What the consent page reads at GET /.account/oidc/consent/: stock
 * ClientInfoHandler's answer (the client's metadata and the signed-in WebID),
 * plus `loginHint` when the app's authorization request carried one.
 */
export type ClientInfo = {
  client: Record<string, string | string[] | undefined>;
  webId?: string;
  loginHint?: string;
};

/**
 * Stock ClientInfoHandler, plus the WebID the app asked for.
 *
 * An app that already knows who is signing in (it was told the WebID before,
 * or the person typed it) sends the standard OIDC `login_hint=<WebID>` on the
 * authorization request. Stock CSS ignores it, so on an account with several
 * WebIDs the consent page preselected the last one this browser authorized,
 * often not the one the app wanted, and the person had to notice.
 *
 * The hint is passed on, never acted on. The consent page preselects it only
 * when it is one of the signed-in account's own WebIDs (it compares whole
 * strings with the list the account API gives it); anything else is ignored
 * and the page behaves as without a hint. Nothing is authorized here: the
 * person still presses Authorize. The hint is whatever the app wrote, so it
 * is only ever compared, never shown and never fetched.
 *
 * Extends the stock handler rather than copying it: the client metadata it
 * returns (and the keys it withholds) stays stock across CSS releases.
 */
export class LoginHintClientInfoHandler extends ClientInfoHandler {
  public constructor(providerFactory: ProviderFactory) {
    super(providerFactory);
  }

  public async handle(input: JsonInteractionHandlerInput): Promise<JsonRepresentation<ClientInfo>> {
    const result = await super.handle(input);
    const loginHint = webIdHint(input.oidcInteraction?.params?.login_hint);
    return loginHint === undefined ? result : { ...result, json: { ...result.json, loginHint }};
  }
}

/**
 * The hint as the app sent it, when it can be a WebID (an http or https URL);
 * undefined otherwise. Returned unchanged, not normalised: the page compares
 * it whole with the account's WebIDs, and `new URL().href` would rewrite it
 * (host case, a trailing slash) into something the app did not send.
 */
export function webIdHint(hint: unknown): string | undefined {
  if (typeof hint !== 'string' || hint.length > 2048) {
    return undefined;
  }
  try {
    const { protocol } = new URL(hint);
    return protocol === 'http:' || protocol === 'https:' ? hint : undefined;
  } catch {
    return undefined;
  }
}
