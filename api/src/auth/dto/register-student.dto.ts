import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MinLength } from 'class-validator';

/**
 * (specs/001-company-role-user-setup contracts/openapi.yaml
 * StudentRegisterRequest, FR-011) `company_id` isn't in that original
 * contract's schema, but is required in practice here — added for
 * consistency with the identical convention 002/003 already established for
 * every other unauthenticated `/auth/*` endpoint: supplied implicitly by the
 * submitting Company's branded app build.
 */
export class RegisterStudentDto {
  /**
   * Letters and spaces only. A registrant's name is a person's name, not a
   * free-text field: digits and punctuation here are either a typo or
   * someone stuffing another value into the field, and the same string is
   * later rendered on order/pickup screens and in SMS copy. Interior
   * spaces are allowed so multi-part names pass, but the value must start
   * and end with a letter — that is what rejects a whitespace-only name,
   * which @MinLength(1) alone lets through.
   */
  @IsString()
  @MinLength(1)
  @Matches(/^[A-Za-z]+(?: +[A-Za-z]+)*$/, {
    message: 'name must contain letters and spaces only',
  })
  name!: string;

  /** Mobile number (UI Design §4.1: numeric, 10 digits). */
  @IsString()
  @Matches(/^\d{10}$/, { message: 'username must be a 10-digit mobile number' })
  username!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsEmail()
  email!: string;

  @IsIn(['male', 'female', 'other'])
  gender!: 'male' | 'female' | 'other';

  @IsUUID()
  company_id!: string;

  @IsUUID()
  category_id!: string;

  @IsOptional()
  @IsUUID()
  department_id?: string;

  /**
   * specs/014-msg91-sms-otp-mobile-verification. Optional at the DTO layer
   * — only actually required/checked in AuthService.registerStudent when
   * MOBILE_VERIFICATION_REQUIRED=true (env-gated until MSG91/DLT template
   * approval completes), so registration keeps working exactly as before
   * while the flag is off.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  mobile_verification_token?: string;
}
