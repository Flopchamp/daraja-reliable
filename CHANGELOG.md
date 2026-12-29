# Changelog

Versions before 0.2.0 predate this file.

## 0.2.0

### Fixed

- **An accepted STK push could be reported as rejected.** The push response was
  checked with `raw.ResponseCode !== '0'`, a strict string comparison. Daraja
  returns this field as `"0"` in some environments and as `0` in others, so a
  numeric zero failed the check and raised `PushRejectedError` for a push
  Safaricom had in fact accepted.

  That is the worst direction for the error to go. `PushRejectedError` means a
  definitive refusal, so a caller acting on it retries, and the customer is
  prompted a second time for a payment the first push had already started.

  The comparison now normalises with `String()`, which is what `stkQuery` already
  did with `Number()` for `ResultCode`. It still rejects `"00"`, a non-zero code
  of either type, and a missing field.

### Changed

- **Phone validation widened to E.164 shape.** `ChargeInput.phone` has always been
  documented as "E.164 digits without `+`", but validation tested `/^254\d{9}$/`
  and threw on anything else, contradicting the field's own doc comment. It now
  accepts `/^[1-9]\d{7,14}$/`: 8 to 15 digits, no leading zero.

  This changes which error a non-Kenyan number produces. It used to fail locally
  with a `ValidationError`. It now reaches Safaricom and is refused there, so
  callers see a `NotRetryableError` instead. If your code catches
  `ValidationError` to detect an unsupported number, that branch no longer fires.

  Leading zeros, a literal `+`, spaces, 7 digits, 16 digits and an empty string
  are all still rejected.

### Why this is a minor bump and not a patch

Nothing in the public API was removed or renamed, but the error a caller receives
for a non-Kenyan number changed class. Anything branching on that is affected, so
it does not belong in a patch release.
