import {
  PushRejectedError,
  type StkPushRequest,
  type StkPushResponse,
  type StkQueryResponse,
  type Transport,
} from '../transport.js';

/**
 * The slice of `daraja-ts` (^2.1) this adapter uses, as a structural type so the package is
 * not a hard dependency. Pass `new Mpesa({...})`.
 *
 * `ResponseCode` is widened to `string | number` deliberately. daraja-ts declares it as
 * `string`, but Daraja sends it as "0" in some environments and as 0 in others, so the
 * declared type is narrower than the wire. Reading it as a string only is the bug this
 * library shipped in 0.1.1.
 */
export interface DarajaTsLike {
  stkPush(params: {
    amount: number;
    phone: string;
    accountReference: string;
    transactionDesc?: string;
    callbackUrl?: string;
  }): Promise<{
    MerchantRequestID: string;
    CheckoutRequestID: string;
    ResponseCode: string | number;
    ResponseDescription?: string;
  }>;
  stkQuery(params: { checkoutRequestId: string }): Promise<{ ResultCode?: string | number }>;
}

export interface DarajaTsAdapterOptions {
  /** Sent as `transactionDesc`. Defaults to "Payment". */
  description?: string;
  /** Overrides the `callbackUrl` the client was constructed with. */
  callbackUrl?: string;
}

/**
 * Classify a thrown daraja-ts error. Its base `MpesaError` sets `name` from the constructor,
 * so we match on that rather than importing the classes.
 *
 * The default is `ambiguous`, and that asymmetry is the point. Calling an ambiguous push a
 * definitive refusal makes the caller retry and prompts the customer twice. Calling a
 * refusal ambiguous only costs a reconciler query that returns nothing.
 */
function classify(err: unknown): 'rejected' | 'ambiguous' {
  if (typeof err !== 'object' || err === null) return 'ambiguous';
  const e = err as { name?: unknown; statusCode?: unknown; cause?: unknown };

  // With maxRetries: 0 the push is still sent once, but the original error arrives wrapped.
  // Classify what is inside, not the wrapper.
  if (e.name === 'MaxRetriesExceededError') {
    return e.cause === undefined ? 'ambiguous' : classify(e.cause);
  }

  switch (e.name) {
    // Refused locally, or refused before Safaricom queued anything. Nothing is in flight.
    case 'ValidationError':
    case 'MissingConfigError':
    case 'InvalidPhoneNumberError':
    case 'InvalidAmountError':
    case 'InvalidUrlError':
    case 'InvalidEnvironmentError':
    case 'MpesaAuthError':
      return 'rejected';
    // 4xx is a refusal. 5xx, or a status we cannot read, may have reached the customer.
    case 'MpesaResponseError':
      return typeof e.statusCode === 'number' && e.statusCode < 500 ? 'rejected' : 'ambiguous';
    default:
      return 'ambiguous'; // TimeoutError, MpesaNetworkError, and anything unrecognised
  }
}

/**
 * Wrap a `daraja-ts` client as a Transport.
 *
 * **Construct the client with `maxRetries: 0`.** daraja-ts marks the push non-idempotent,
 * but in version 2.1.0 that flag is only consulted for timeouts and network errors. A push
 * answered with HTTP 5xx or 429 is re-sent up to `maxRetries` more times, and Safaricom can
 * return a 5xx after it has already accepted and queued the prompt. Retrying there prompts
 * the customer again, which is the failure this library exists to prevent, and it happens
 * underneath the state machine where nothing here can see it.
 *
 * This adapter cannot enforce the setting, because the client is constructed by the caller
 * and keeps its config private. It is a documented precondition, not a guarantee, and that
 * is worth saying plainly rather than hiding.
 *
 *     const mpesa = new Mpesa({ ...creds, maxRetries: 0 });
 *     const transport = darajaTsAdapter(mpesa, { callbackUrl: 'https://...' });
 */
export function darajaTsAdapter(mpesa: DarajaTsLike, o: DarajaTsAdapterOptions = {}): Transport {
  return {
    async stkPush(req: StkPushRequest): Promise<StkPushResponse> {
      let raw: Awaited<ReturnType<DarajaTsLike['stkPush']>>;
      try {
        raw = await mpesa.stkPush({
          amount: req.amount,
          phone: req.phone,
          accountReference: req.accountRef,
          transactionDesc: o.description ?? 'Payment',
          ...(o.callbackUrl === undefined ? {} : { callbackUrl: o.callbackUrl }),
        });
      } catch (err) {
        if (classify(err) === 'rejected') {
          throw new PushRejectedError(err instanceof Error ? err.message : 'push rejected');
        }
        throw err; // ambiguous: the core records push_unknown
      }

      // daraja-ts resolves on any HTTP 200, whatever ResponseCode says, so the refusal check
      // belongs here rather than in the catch. String() because the field arrives both ways.
      if (String(raw.ResponseCode) !== '0') {
        throw new PushRejectedError(
          `ResponseCode ${String(raw.ResponseCode)}: ${String(raw.ResponseDescription ?? '')}`,
        );
      }
      return {
        checkoutRequestId: String(raw.CheckoutRequestID ?? ''),
        merchantRequestId: String(raw.MerchantRequestID ?? ''),
      };
    },

    async stkQuery(checkoutRequestId: string): Promise<StkQueryResponse> {
      // daraja-ts retries the query, which is safe and wanted. On exhaustion it throws, and
      // that throw propagates: this must never return a guess.
      const raw = await mpesa.stkQuery({ checkoutRequestId });
      if (raw.ResultCode === undefined || raw.ResultCode === '') return { status: 'processing' };
      const code = Number(raw.ResultCode);
      if (!Number.isFinite(code)) throw new Error(`unparseable ResultCode "${String(raw.ResultCode)}"`);
      return { status: 'done', resultCode: code };
    },
  };
}
