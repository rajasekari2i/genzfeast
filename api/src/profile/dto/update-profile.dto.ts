import { IsEmail, IsOptional, IsString, IsUUID, Matches, MinLength } from 'class-validator';

/**
 * Matches contracts/openapi.yaml's ProfileUpdateRequest.
 *
 * `name` IS accepted (every role may correct their own display name).
 * `username` and `category_id` are still absent entirely — FR-005/FR-008
 * keep those permanently read-only, so there is nothing for the DTO to even
 * reject; the global ValidationPipe's `forbidNonWhitelisted` rejects any
 * such field a client tries to send. Username in particular is the login
 * identifier and is unique per tenant, so letting a user change it here
 * would need a uniqueness check and a session story this endpoint does not
 * have.
 *
 * `name` is held to the same letters-and-spaces rule as
 * RegisterStudentDto: the value is a person's name, not free text, and the
 * same string is rendered on order/pickup screens and in SMS copy, so
 * digits and punctuation here are either a typo or a value stuffed into
 * the wrong field. Note this is now STRICTER than UpdateTenantUserDto's
 * bare MinLength(1) — an admin editing a user's name for them is not yet
 * held to the pattern. See the note on that DTO.
 */
export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @Matches(/^[A-Za-z]+(?: +[A-Za-z]+)*$/, {
    message: 'name must contain letters and spaces only',
  })
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  /** Student only — enforced in ProfileService, not here (needs the caller's role). */
  @IsOptional()
  @IsUUID()
  department_id?: string;
}
