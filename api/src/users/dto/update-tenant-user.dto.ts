import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MinLength } from 'class-validator';

/**
 * PATCH semantics (coding_standard.md §6) — every field optional, only
 * submitted fields change. CreateTenantUserDto's own field set, all made
 * optional; `password` omitted means "keep the existing one". Unlike
 * creation, a student's `category_id` isn't force-required here — editing
 * an existing row never needs to re-supply a value that's already set, and
 * this endpoint has no way to know the resulting role without re-deriving
 * it, so that check stays create-only (mirrors this task's own System Admin
 * equivalent, UpdateAdminUserDto, which has the same boundary).
 */
export class UpdateTenantUserDto {
  /**
   * Deliberately NOT held to UpdateProfileDto's letters-and-spaces pattern
   * yet — an admin editing someone else's name is a separate decision from
   * a user editing their own, and tightening it here would start rejecting
   * names already stored through this endpoint. Worth reconciling: the two
   * paths write the same column.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  /**
   * Mobile number — same rule as creation. An edit is the same hole if it
   * is left unchecked: a valid username could be updated to junk.
   */
  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/, { message: 'username must be a 10-digit mobile number' })
  username?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsIn(['male', 'female', 'other'])
  gender?: 'male' | 'female' | 'other';

  @IsOptional()
  @IsIn(['company_staff', 'student', 'teaching', 'non_teaching'])
  role?: 'company_staff' | 'student' | 'teaching' | 'non_teaching';

  @IsOptional()
  @IsUUID()
  category_id?: string;

  @IsOptional()
  @IsUUID()
  department_id?: string;
}
