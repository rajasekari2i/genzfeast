import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, radius } from '../../theme/tokens';
import { Screen } from '../../components/Screen';
import { AdminPageHeader } from '../../components/AdminPageHeader';
import { Dropdown } from '../../components/Dropdown';
import { PasswordInput } from '../../components/PasswordInput';
import { FormField } from '../../components/FormField';
import { createTypedClient } from '../../api/client';
import type { TenantAdminStaffStackParamList } from '../../navigation/TenantAdminStaffNavigator';
import type { paths } from '../../api/generated/001-company-role-user-setup';

type Props = NativeStackScreenProps<TenantAdminStaffStackParamList, 'UserCreateEdit'>;

const client = createTypedClient<paths>();

const GENDER_OPTIONS = [
  { label: 'Male', value: 'male' as const },
  { label: 'Female', value: 'female' as const },
  { label: 'Other', value: 'other' as const },
];

const ROLE_OPTIONS = [
  { label: 'Company Staff', value: 'company_staff' as const },
  { label: 'Student', value: 'student' as const },
  { label: 'Teaching', value: 'teaching' as const },
  { label: 'Non-Teaching', value: 'non_teaching' as const },
];

type Role = 'company_staff' | 'student' | 'teaching' | 'non_teaching';

/**
 * Company Admin's own-company "Create/Edit User" — company_staff/student/
 * teaching/non_teaching only (company_admin dropped from this screen on
 * explicit request). No GET-by-id endpoint for a single tenant user (only
 * list/create/update/delete, and the list itself isn't paginated — unlike
 * Products/Departments/Categories), so edit mode re-fetches the list and
 * finds the matching row, same as CompanyCreateEditScreen's own pattern.
 * Category (required) + Department (optional) only show when role is
 * 'student', mirroring RegisterScreen's own requirement.
 */
export function UserCreateEditScreen({ route, navigation }: Props) {
  const { userId } = route.params ?? {};
  const isEdit = Boolean(userId);

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [gender, setGender] = useState<'male' | 'female' | 'other' | undefined>(undefined);
  const [role, setRole] = useState<Role | undefined>(undefined);
  const [categoryId, setCategoryId] = useState<string | undefined>(undefined);
  const [departmentId, setDepartmentId] = useState<string | undefined>(undefined);
  const [categories, setCategories] = useState<{ label: string; value: string }[]>([]);
  const [departments, setDepartments] = useState<{ label: string; value: string }[]>([]);
  const [loadingUser, setLoadingUser] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      // /tenant/categories and /tenant/departments are both server-side
      // paginated (10 per page) — these dropdowns need every row, so they
      // request the max page size (50) instead of paging through results.
      const [categoriesResult, departmentsResult] = await Promise.all([
        client.GET('/tenant/categories', { params: { query: { limit: 50 } } }),
        client.GET('/tenant/departments', { params: { query: { limit: 50 } } }),
      ]);
      if (categoriesResult.data?.items) {
        setCategories(
          categoriesResult.data.items
            .filter((c): c is { id: string; name: string } => Boolean(c.id && c.name))
            .map((c) => ({ label: c.name, value: c.id })),
        );
      }
      if (departmentsResult.data?.items) {
        setDepartments(
          departmentsResult.data.items
            .filter((d): d is { id: string; name: string } => Boolean(d.id && d.name))
            .map((d) => ({ label: d.name, value: d.id })),
        );
      }
    })();
  }, []);

  /**
   * Two ways this prefill used to fail silently, both leaving a blank form
   * that reads as a real user with no details: the request erroring, and
   * the id simply not being in the returned list (deleted since the list
   * screen rendered). Either way the form would be offering to PATCH a
   * record it never read, so both block Save.
   */
  const [prefillFailed, setPrefillFailed] = useState(false);

  const loadExisting = useCallback(async () => {
    if (!userId) return;
    setLoadingUser(true);
    setPrefillFailed(false);
    setErrorMessage(null);
    try {
      const { data, error } = await client.GET('/tenant/users');
      if (error || !data) {
        setPrefillFailed(true);
        setErrorMessage('Could not load this user.');
        return;
      }
      const existing = data.find((u) => u.id === userId);
      if (!existing) {
        setPrefillFailed(true);
        setErrorMessage('This user no longer exists.');
        return;
      }
      setName(existing.name ?? '');
      setUsername(existing.username ?? '');
      setEmail(existing.email ?? '');
      setGender(existing.gender as 'male' | 'female' | 'other' | undefined);
      setRole(existing.role as Role | undefined);
      setCategoryId(existing.category_id ?? undefined);
      setDepartmentId(existing.department_id ?? undefined);
    } catch {
      setPrefillFailed(true);
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setLoadingUser(false);
    }
  }, [userId]);

  useEffect(() => {
    loadExisting();
  }, [loadExisting]);

  async function handleSave() {
    if (prefillFailed) {
      setErrorMessage((current) => current ?? 'Could not load this user. Retry before saving.');
      return;
    }
    const missing = [
      !name.trim() && 'Name',
      !username.trim() && 'Username',
      !isEdit && password.length < 8 && 'Password (min 8 characters)',
      isEdit && password.length > 0 && password.length < 8 && 'Password (min 8 characters)',
      !email.trim() && 'Email',
      !gender && 'Gender',
      !role && 'Role',
      role === 'student' && !categoryId && 'Category',
    ].filter((field): field is string => Boolean(field));
    if (missing.length > 0) {
      setErrorMessage(`Missing: ${missing.join(', ')}.`);
      return;
    }
    // The username IS the mobile number: it is what the user logs in with
    // and where MSG91 sends a password-reset OTP. Saving "abc" here
    // produced an account that could never receive that SMS. Checked after
    // the missing-fields pass so an empty field still reads as missing
    // rather than as a format complaint.
    if (!/^\d{10}$/.test(username.trim())) {
      setErrorMessage('Username must be a 10-digit mobile number.');
      return;
    }

    setSaving(true);
    setErrorMessage(null);

    const { error } = userId
      ? await client.PATCH('/tenant/users/{userId}', {
          params: { path: { userId } },
          body: {
            name: name.trim(),
            username: username.trim(),
            ...(password.length > 0 && { password }),
            email: email.trim(),
            gender: gender as 'male' | 'female' | 'other',
            role: role as Role,
            ...(role === 'student' && { category_id: categoryId, department_id: departmentId }),
          },
        })
      : await client.POST('/tenant/users', {
          body: {
            name: name.trim(),
            username: username.trim(),
            password,
            email: email.trim(),
            gender: gender as 'male' | 'female' | 'other',
            role: role as Role,
            ...(role === 'student' && { category_id: categoryId, department_id: departmentId }),
          },
        });

    if (error) {
      setErrorMessage((error as { message?: string })?.message ?? 'Could not save user.');
      setSaving(false);
      return;
    }

    navigation.goBack();
  }

  if (loadingUser) {
    return <Screen surface="admin" title="Edit User" specRef="UI Design §5.4" />;
  }

  return (
    <Screen
      surface="admin"
      title={isEdit ? 'Edit User' : 'Create User'}
      specRef="UI Design §5.4"
      scroll={false}
      header={
        <AdminPageHeader
          title={isEdit ? 'Edit user' : 'Add user'}
          onBack={() => navigation.goBack()}
        />
      }
    >
      {/* "Company Admin · Add / edit user": one white section card holding
          every field, admin-tone inputs, and Cancel/Save pinned below at
          flex 1 / flex 2 with a NAVY primary. */}
      <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: 8 }}>
        <View
          style={{ borderRadius: radius['5xl'], borderWidth: 1, borderColor: colors.borderCard }}
          className="bg-surface p-md gap-sm"
        >
        <FormField tone="admin" label="Name" placeholder="Arun Prakash" value={name} onChangeText={setName} />
        <FormField
          tone="admin"
          label="Username (mobile number)"
          placeholder="9876543210"
          keyboardType="phone-pad"
          autoCapitalize="none"
          /* Digits only, capped at 10 — stops the invalid value being typed
             rather than only complaining about it on save. phone-pad still
             offers +, *, # on some keyboards, so the strip is not
             redundant with keyboardType. */
          maxLength={10}
          value={username}
          onChangeText={(text) => setUsername(text.replace(/\D/g, ''))}
        />
        <PasswordInput
          tone="admin"
          label={isEdit ? 'New password' : 'Temporary password'}
          placeholder={isEdit ? 'Leave blank to keep current' : 'Min 8 characters'}
          hint="Min 8 characters. When editing, leave blank to keep the current one."
          value={password}
          onChangeText={setPassword}
        />
        <FormField
          tone="admin"
          label="Email"
          placeholder="arun@college.edu"
          keyboardType="email-address"
          autoCapitalize="none"
          value={email}
          onChangeText={setEmail}
        />
        <Dropdown label="Gender" value={gender} options={GENDER_OPTIONS} onChange={setGender} placeholder="Select Gender" />
        <Dropdown label="Role" value={role} options={ROLE_OPTIONS} onChange={setRole} placeholder="Select Role" />
        {role === 'student' ? (
          <>
            <Dropdown
              label="Category"
              value={categoryId}
              options={categories}
              onChange={setCategoryId}
              placeholder="Select Category"
            />
            <Dropdown
              label="Department (optional)"
              value={departmentId}
              options={departments}
              onChange={setDepartmentId}
              placeholder="Select Department"
            />
          </>
        ) : null}

        </View>

        {errorMessage ? <Text className="text-body text-red-strong pt-sm">{errorMessage}</Text> : null}
        {/* The prefill is retryable from here — otherwise the
            blocked Save above would be a dead end. */}
        {prefillFailed ? (
          <Pressable onPress={loadExisting} accessibilityRole="button" className="min-h-touch justify-center">
            <Text className="text-label-lg text-link">Retry</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <View className="flex-row gap-sm pt-sm">
        <Pressable
          onPress={() => navigation.goBack()}
          disabled={saving}
          accessibilityRole="button"
          style={{ flex: 1, height: 56, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.borderChip }}
          className="items-center justify-center active:opacity-70"
        >
          <Text className="text-price text-text-primary">Cancel</Text>
        </Pressable>
        <Pressable
          onPress={handleSave}
          disabled={saving}
          accessibilityRole="button"
          accessibilityState={{ disabled: saving }}
          style={{
            flex: 2,
            height: 56,
            borderRadius: radius.pill,
            backgroundColor: colors.primaryVariant,
            opacity: saving ? 0.6 : 1,
          }}
          className="flex-row items-center justify-center gap-xs"
        >
          {saving ? <ActivityIndicator size="small" color={colors.surface} /> : null}
          <Text className="text-price text-surface">{isEdit ? 'Save user' : 'Add user'}</Text>
        </Pressable>
      </View>
    </Screen>
  );
}
