import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Screen } from '../../components/Screen';
import { Icon } from '../../components/Icon';
import { InfoCard, InfoRow } from '../../components/InfoCard';
import { colors } from '../../theme/tokens';
import { FormField } from '../../components/FormField';
import { CategoryChip } from '../../components/CategoryChip';
import { createTypedClient } from '../../api/client';
import type { ProfileStackParamList } from '../../navigation/ProfileNavigator';
import type { paths as ProfilePaths } from '../../api/generated/007-user-profile-management';
import type { paths as DepartmentsPaths } from '../../api/generated/001-company-role-user-setup';
import { validateEmail, validateName } from '../../validation/fields';

type Props = NativeStackScreenProps<ProfileStackParamList, 'EditProfile'>;

const profileClient = createTypedClient<ProfilePaths>();
const departmentsClient = createTypedClient<DepartmentsPaths>();

type DepartmentOption = { id: string; name: string };

/**
 * UI Design §4.11 — Name/Username shown for context only (never editable,
 * FR-003/FR-008); Email always editable; Department editable for a Student
 * only (fetched from GET /tenant/departments — the same endpoint's
 * `student` read access already covers this caller, specs/001).
 */
export function EditProfileScreen({ navigation }: Props) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [isStudent, setIsStudent] = useState(false);
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  /** The department name /me/profile reported, kept so the section can show
      the current value even when the selectable list fails to load. */
  const [currentDepartmentName, setCurrentDepartmentName] = useState<string | null>(null);
  const [departmentsLoading, setDepartmentsLoading] = useState(false);
  const [departmentsError, setDepartmentsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Per-field messages, shown under the field they belong to — same split
  // as Register: the banner carries server and whole-form problems only.
  const [nameError, setNameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const { data, error } = await profileClient.GET('/me/profile', {});
        if (error || !data) {
          setErrorMessage('Could not load your profile. Please try again.');
          return;
        }

        setName(data.name ?? '');
        setUsername(data.username ?? '');
        setEmail(data.email ?? '');
        setCurrentDepartmentName(data.department ?? null);
        // `role` is the explicit answer. The previous `data.category !==
        // undefined` inferred it from a field that only a Student's profile
        // carries — true today, but it reads as a bug and breaks the moment
        // the mapper hands any other role a category.
        const studentAccount = data.role === 'student';
        setIsStudent(studentAccount);
        if (studentAccount) {
          await loadDepartments(data.department ?? null);
        }
      } catch {
        setErrorMessage('Could not reach the server. Please check your connection and try again.');
      } finally {
        // In a finally, not after the awaits: a throw used to skip it and
        // strand the whole screen on its loading placeholder.
        setLoading(false);
      }
    })();
  }, []);

  /**
   * The Department list is its own request with its own outcome, because it
   * has three endings the UI must tell apart: loaded, failed, and a canteen
   * that simply has no departments (they are optional per Company). All
   * three used to render the same never-ending spinner.
   */
  async function loadDepartments(currentName: string | null) {
    setDepartmentsLoading(true);
    setDepartmentsError(null);
    try {
      // /tenant/departments is server-side paginated (10 per page) — this
      // picker needs every department to find the student's own by name, so
      // it requests the max page size (50) instead of paging through
      // results. A company with more than 50 departments isn't handled here
      // (an edge case well beyond any real college).
      const { data, error } = await departmentsClient.GET('/tenant/departments', {
        params: { query: { limit: 50 } },
      });
      if (error || !data?.items) {
        setDepartmentsError('Could not load departments.');
        return;
      }
      const items = data.items.filter((d): d is DepartmentOption => Boolean(d.id && d.name));
      setDepartments(items);
      setDepartmentId(items.find((d) => d.name === currentName)?.id ?? null);
    } catch {
      setDepartmentsError('Could not load departments.');
    } finally {
      setDepartmentsLoading(false);
    }
  }

  async function handleSave() {
    // Both rules are the server's (UpdateProfileDto) — re-run here so a bad
    // value lands under its own field instead of arriving as a generic 400.
    // Email is not optional in practice: `users.email` is NOT NULL, so a
    // cleared box is a value the server would reject anyway.
    const nameProblem = validateName(name);
    const emailProblem = validateEmail(email);
    setNameError(nameProblem);
    setEmailError(emailProblem);
    if (nameProblem || emailProblem) {
      setErrorMessage(null);
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    const { error } = await profileClient.PATCH('/me/profile', {
      body: {
        name: name.trim(),
        email: email.trim(),
        ...(isStudent && departmentId ? { department_id: departmentId } : {}),
      },
    });
    setSaving(false);

    if (error) {
      setErrorMessage((error as { message?: string })?.message ?? 'Could not save. Please check your details.');
      return;
    }

    Alert.alert('Profile updated');
    navigation.goBack();
  }

  if (loading) {
    return <Screen title="Edit Profile" specRef="UI Design §4.11" />;
  }

  return (
    <Screen title="Edit Profile" scroll={false}>
      <View className="flex-1 gap-md">
        {/* No artboard for this screen (FR-029), so it borrows ProfileScreen's
            language wholesale: the same 44px back control, the same Bricolage
            title, and the same espresso action pill — here Save rather than
            Edit. Shared across every role, since ProfileNavigator is mounted
            once in AppShell for all of them. */}
        <View className="flex-row items-center gap-sm">
          <Pressable
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ borderWidth: 1, borderColor: colors.borderSoft }}
            className="w-touch h-touch rounded-pill bg-surface items-center justify-center"
          >
            <Icon name="chevronLeft" size={20} color={colors.espresso} />
          </Pressable>
          <Text className="flex-1 text-title text-text-primary">Edit profile</Text>
          <Pressable
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
            accessibilityState={{ disabled: saving }}
            style={{ opacity: saving ? 0.6 : 1 }}
            className="h-touch px-md bg-espresso rounded-pill flex-row items-center gap-xs"
          >
            {saving ? (
              <ActivityIndicator size="small" color={colors.surface} />
            ) : (
              <Icon name="check" size={16} color={colors.surface} />
            )}
            <Text className="text-label-bold text-surface">Save</Text>
          </Pressable>
        </View>

        {/* Name and Username are permanently read-only (FR-030). Profile
            presents unchangeable values as LIST ROWS with a lock on the
            label, not as disabled inputs — a disabled text box invites a tap
            that does nothing. Same treatment here. */}
        {/* Username alone is permanently read-only (FR-005): it is the login
            identifier and is unique per tenant, so changing it would need a
            uniqueness check and a session story /me/profile does not have.
            Name IS editable for every role — the endpoint accepts it. */}
        <InfoCard>
          <InfoRow label="Username" noteIcon="lock" value={username || '—'} last />
        </InfoCard>

        <View className="gap-md">
          <FormField
            label="Name"
            value={name}
            autoCapitalize="words"
            error={nameError}
            /* On blur, not per keystroke — see RegisterScreen's note: a
               rule that fires mid-word is noise. Clearing on edit stops a
               correction from still showing red. */
            onBlur={() => setNameError(validateName(name))}
            onChangeText={(text) => {
              setName(text);
              if (nameError) setNameError(null);
            }}
          />
          <FormField
            label="Email"
            keyboardType="email-address"
            autoCapitalize="none"
            value={email}
            error={emailError}
            onBlur={() => setEmailError(validateEmail(email))}
            onChangeText={(text) => {
              setEmail(text);
              if (emailError) setEmailError(null);
            }}
          />

          {isStudent ? (
            <View className="gap-sm">
              <Text className="text-label text-text-body">Department</Text>
              {departmentsLoading ? (
                <ActivityIndicator />
              ) : departmentsError ? (
                // A failure keeps the current department visible and offers
                // a retry — the rest of the form still saves without it.
                <View className="gap-xs">
                  <Text className="text-caption text-red-strong">{departmentsError}</Text>
                  {currentDepartmentName ? (
                    <Text className="text-caption text-text-secondary">
                      Current: {currentDepartmentName}
                    </Text>
                  ) : null}
                  <Pressable
                    onPress={() => loadDepartments(currentDepartmentName)}
                    accessibilityRole="button"
                    className="self-start min-h-touch justify-center"
                  >
                    <Text className="text-label-lg text-link">Retry</Text>
                  </Pressable>
                </View>
              ) : departments.length === 0 ? (
                <Text className="text-caption text-text-secondary">
                  No departments have been set up for this canteen yet.
                </Text>
              ) : (
                <View className="flex-row flex-wrap">
                  {departments.map((d) => (
                    <CategoryChip
                      key={d.id}
                      label={d.name}
                      selected={departmentId === d.id}
                      onPress={() => setDepartmentId(d.id)}
                    />
                  ))}
                </View>
              )}
            </View>
          ) : null}

          {errorMessage ? <Text className="text-body text-red-strong">{errorMessage}</Text> : null}
        </View>
      </View>
    </Screen>
  );
}
