import { IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Diagnostics the client may attach when reporting an abandoned checkout.
 *
 * Purely forensic — NOTHING here changes what the order becomes. The order
 * still moves payment_pending -> payment_cancelled either way; these fields
 * only decide which `order_audit_logs` event records it, and what the
 * server logs alongside it.
 *
 * They exist because the Razorpay sheet sometimes fails to load on a first
 * payment after a fresh install ("Uh! oh! Something went wrong"), and the
 * client used to swallow the SDK's rejection entirely — so a genuine
 * gateway failure and a diner simply closing the sheet were
 * indistinguishable after the fact. Both arrive through the same catch
 * block.
 *
 * Every field is optional: an older build, or any path with no error to
 * report, calls this endpoint with no body at all and must keep working.
 */
export class PaymentCancelledDto {
  /**
   * Razorpay's own numeric error code, passed through verbatim from the
   * SDK's `onPaymentError`. Deliberately NOT interpreted — this makes no
   * claim about which value means "user cancelled" versus "network
   * failure", because that mapping has not been verified against this SDK
   * version. Record it faithfully and let the data say.
   */
  @IsOptional()
  @IsInt()
  gateway_error_code?: number;

  /**
   * The SDK's human-readable description. Capped so a runaway or hostile
   * client cannot write unbounded text into a log line.
   */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  gateway_error_description?: string;
}
