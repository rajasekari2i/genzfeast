import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Screen } from '../../components/Screen';
import { AuthHeader, Highlight } from '../../components/AuthChrome';
import { PrimaryButton } from '../../components/PrimaryButton';
import { PasswordInput } from '../../components/PasswordInput';
import { CategoryChip } from '../../components/CategoryChip';
import { FormField } from '../../components/FormField';
import { OtpInput } from '../../components/OtpInput';
import type { AuthStackParamList } from '../../navigation/AuthNavigator';
import { createTypedClient, storeSession } from '../../api/client';
import { validateEmail, validateMobile, validateName } from '../../validation/fields';
import { getBuildCompanyId, getTenantDisplayName } from '../../config/tenant';
import { areNotificationsEnabled, getDevicePushToken } from '../../notifications/pushToken';
import { useAuth } from '../../auth/AuthContext';
import type { paths as RegisterPaths } from '../../api/generated/002-registration-login-jwt-auth';
import type { paths as OptionsPaths } from '../../api/generated/001-company-role-user-setup';
import type { paths as MobileVerificationPaths } from '../../api/generated/014-msg91-sms-otp-mobile-verification';

type Props = NativeStackScreenProps<AuthStackParamList, 'Register'>;

const registerClient = createTypedClient<RegisterPaths>();
const optionsClient = createTypedClient<OptionsPaths>();
const mobileVerificationClient = createTypedClient<MobileVerificationPaths>();

type Option = { id: string; name: string };
type OtpStatus = 'idle' | 'sent' | 'verified';

const GENDER_OPTIONS = [
  { label: 'Male', value: 'male' as const },
  { label: 'Female', value: 'female' as const },
  { label: 'Other', value: 'other' as const },
];

function toOptions(raw: { id?: string; name?: string }[] | undefined): Option[] {
  return (raw ?? []).filter((o): o is Option => Boolean(o.id && o.name));
}

/**
 * UI Design §4.1. Fields: Name, Username, Password, Category, Department,
 * Email. Category/Department are populated from GET /auth/register/options
 * (a pre-auth lookup added alongside this wiring — see AuthService.
 * getRegistrationOptions). On success, the register response already carries
 * a session (specs/002 FR-001), so this screen calls `useAuth().signIn`
 * directly — no separate login step, and RootNavigator flips to the
 * role-based AppShell on its own, per UI Design's "Register → (auto-login) →
 * Home".
 *
 * specs/014-msg91-sms-otp-mobile-verification: mobile-number verification is
 * folded into this screen (no separate RegisterMobileVerifyScreen route
 * anymore). The primary button is a pure function of `otpStatus` — "Send
 * OTP" → "Verify OTP" → "Register" — with "Resend code" and "Skip for now"
 * as small links alongside it, not folded into the button itself.
 */
export function RegisterScreen() {
  // No route props on this screen — the back control reaches navigation
  // through the hook.
  const navigation = useNavigation();
  const { signIn } = useAuth();
  const canteen = getTenantDisplayName();
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [gender, setGender] = useState<'male' | 'female' | 'other' | undefined>(undefined);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [categories, setCategories] = useState<Option[]>([]);
  const [departments, setDepartments] = useState<Option[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Per-field messages, shown under the field they belong to. The banner
  // above stays for whole-form and server problems only — a field rule
  // reported there names a field the eye then has to hunt for.
  const [nameError, setNameError] = useState<string | null>(null);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  // Mobile-number verification state (specs/014-msg91-sms-otp-mobile-verification).
  const [otpStatus, setOtpStatus] = useState<OtpStatus>('idle');
  // The number `otpStatus` actually applies to — not necessarily `username`,
  // which the student can keep editing.
  const [otpMobileNumber, setOtpMobileNumber] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verificationToken, setVerificationToken] = useState<string | undefined>(undefined);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpMessage, setOtpMessage] = useState<string | null>(null);
  // null while unchecked (avoids a flash of the warning before the first
  // check resolves). Re-checked on every foreground resume, not just on
  // mount, since the student may go enable it in phone Settings themselves
  // (we never navigate there for them) and come back mid-registration.
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadOptions() {
      const companyId = getBuildCompanyId();
      if (!companyId) {
        if (!cancelled) {
          setErrorMessage('This build is not configured with a Company. Cannot register.');
          setLoadingOptions(false);
        }
        return;
      }

      const { data, error } = await optionsClient.GET('/auth/register/options', {
        params: { query: { company_id: companyId } },
      });

      if (cancelled) return;
      if (error || !data) {
        setErrorMessage('Could not load Category/Department options. Please try again later.');
      } else {
        setCategories(toOptions(data.categories));
        setDepartments(toOptions(data.departments));
      }
      setLoadingOptions(false);
    }

    loadOptions();
    return () => {
      cancelled = true;
    };
  }, []);

  // specs/014-msg91-sms-otp-mobile-verification. This build's Company may
  // rely on push as the OTP's only delivery channel (is_sms=false, not
  // known client-side) — surfaced here rather than only after a confusing
  // "Could not send verification code" failure, so the student can fix it
  // before tapping Send OTP at all. Read-only (areNotificationsEnabled
  // never prompts) — the one prompt this app shows is App.tsx's, at first
  // launch.
  useEffect(() => {
    let cancelled = false;
    async function check() {
      const enabled = await areNotificationsEnabled();
      if (!cancelled) {
        setNotificationsEnabled(enabled);
      }
    }
    check();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        check();
      }
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  // Editing the mobile number after a send/verify invalidates whatever
  // otpStatus applied to the old number — a derived reset, not a locked
  // field, so a stale verification can never ride along with a different
  // number (no "change number" affordance needed).
  useEffect(() => {
    if (otpMobileNumber !== null && otpStatus !== 'idle' && username.trim() !== otpMobileNumber) {
      setOtpStatus('idle');
      setOtpMobileNumber(null);
      setCode('');
      setVerificationToken(undefined);
      setOtpMessage(null);
      setOtpError(null);
    }
  }, [username, otpMobileNumber, otpStatus]);

  // The FCM push itself (auth.service.ts sendMobileVerification, when
  // is_sms=false or MSG91 fails) now carries a visible `notification` — the
  // student reads the code off it and types it in below, no auto-fill.
  // Displaying it is handled by App.tsx's always-on
  // registerForegroundMobileVerificationListener, not here — see that
  // file's own note on why a listener scoped to this screen's otpStatus
  // used to race the push and miss it.

  async function handleSendOtp() {
    setOtpError(null);
    setOtpMessage(null);

    const companyId = getBuildCompanyId();
    if (!companyId) {
      setOtpError('This build is not configured with a Company. Cannot register.');
      return;
    }
    const mobileProblem = validateMobile(username);
    if (mobileProblem) {
      setUsernameError(mobileProblem);
      setOtpError(mobileProblem);
      return;
    }
    setUsernameError(null);

    setOtpBusy(true);
    try {
      // Best-effort — a null token (no Firebase configured, denied
      // permission, or a simulator) is submitted as undefined; the server
      // simply has no fallback to attempt if SMS then fails.
      const fcmToken = await getDevicePushToken();
      const { data, error } = await mobileVerificationClient.POST('/auth/register/send-verification', {
        body: { company_id: companyId, mobile_number: username.trim(), fcm_token: fcmToken ?? undefined },
      });
      if (error || !data) {
        const message = (error as { message?: string } | undefined)?.message;
        setOtpError(message ?? 'Could not send a code. Please try again.');
        return;
      }
      setOtpMessage(data.message ?? null);
      setOtpMobileNumber(username.trim());
      setCode('');
      setOtpStatus('sent');
    } catch {
      setOtpError('Could not reach the server. Please check your connection and try again.');
    } finally {
      setOtpBusy(false);
    }
  }

  async function handleVerifyOtp() {
    setOtpError(null);

    const companyId = getBuildCompanyId();
    if (!companyId || !otpMobileNumber) return;
    if (!code.trim()) {
      setOtpError('Enter the code sent to your mobile number.');
      return;
    }

    setOtpBusy(true);
    try {
      const { data, error } = await mobileVerificationClient.POST('/auth/register/verify-mobile', {
        body: { company_id: companyId, mobile_number: otpMobileNumber, code: code.trim() },
      });
      if (error || !data) {
        setOtpError('That code is invalid or has expired. Please try again.');
        return;
      }
      setVerificationToken(data.verification_token);
      setOtpStatus('verified');
    } catch {
      setOtpError('Could not reach the server. Please check your connection and try again.');
    } finally {
      setOtpBusy(false);
    }
  }

  async function submitRegistration(tokenToUse: string | undefined) {
    setErrorMessage(null);

    const companyId = getBuildCompanyId();
    if (!companyId) {
      setErrorMessage('This build is not configured with a Company. Cannot register.');
      return;
    }
    // Every field rule is re-run here, not just the ones the student
    // happened to blur, and each lands under its own field. Password has no
    // box of its own to carry a message, so it stays on the banner.
    const nameProblem = validateName(name);
    const mobileProblem = validateMobile(username);
    const emailProblem = validateEmail(email);
    setNameError(nameProblem);
    setUsernameError(mobileProblem);
    setEmailError(emailProblem);
    if (nameProblem || mobileProblem || emailProblem) {
      setErrorMessage('Please correct the highlighted fields.');
      return;
    }
    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters.');
      return;
    }
    if (!gender) {
      setErrorMessage('Please select a Gender.');
      return;
    }
    if (!categoryId) {
      setErrorMessage('Please select a Category.');
      return;
    }

    setSubmitting(true);
    try {
      const { data, error } = await registerClient.POST('/auth/register', {
        body: {
          name: name.trim(),
          username: username.trim(),
          password,
          email: email.trim(),
          gender,
          category_id: categoryId,
          department_id: departmentId ?? undefined,
          company_id: companyId,
          mobile_verification_token: tokenToUse,
        },
      });

      if (error || !data) {
        // contracts/openapi.yaml's ValidationError/DuplicateUsername
        // responses don't declare a body schema (unlike ErrorResponse
        // elsewhere), even though the server's global exception filter
        // always returns { message } — read it defensively.
        const message = (error as { message?: string } | undefined)?.message;
        setErrorMessage(message ?? 'Registration failed. Please check your details and try again.');
        return;
      }

      await storeSession(data);
      if (data.user) {
        signIn(data.user);
      }
    } catch {
      setErrorMessage('Could not reach the server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  }

  const primaryButton =
    otpStatus === 'idle'
      ? { label: 'Send OTP', onPress: handleSendOtp, loading: otpBusy, disabled: otpBusy }
      : otpStatus === 'sent'
        ? { label: 'Verify OTP', onPress: handleVerifyOtp, loading: otpBusy, disabled: otpBusy }
        : {
            label: 'Register',
            onPress: () => submitRegistration(verificationToken),
            loading: submitting,
            disabled: submitting || loadingOptions,
          };

  return (
    <Screen title="Register">
      <View className="gap-lg">
        {/* The native header is gone (section 02 has none), so the back
            control lives in the artboards' shared auth row alongside the
            canteen name. It used to rely on the stack header for back. */}
        <AuthHeader onBack={() => navigation.goBack()} canteen={canteen} />

        <View className="gap-xs">
          {/* 32/36/-1 in the artboard, with "feast" on a brand plate — the
              old `title` (28) with a bg-primary span was close but not it. */}
          <View className="flex-row flex-wrap items-center">
            <Text className="text-display-sm text-text-primary">Join the </Text>
            <Highlight textClassName="text-display-sm text-espresso">feast</Highlight>
          </View>
          <Text className="text-body text-text-secondary">
            One minute. Then your canteen is in your pocket.
          </Text>
        </View>

        <View className="gap-md">
          <FormField
            label="Full name"
            placeholder="Firstname Lastname"
            value={name}
            error={nameError}
            /* Validated on blur rather than per keystroke: "Use letters and
               spaces only" firing on the first character of a name nobody
               has finished typing is noise, not help. Clearing on edit means
               a correction stops showing stale red immediately. */
            onBlur={() => setNameError(validateName(name))}
            onChangeText={(text) => {
              setName(text);
              if (nameError) setNameError(null);
            }}
          />

          <View className="gap-xs">
            <Text className="text-label text-text-body">Mobile number (your username)</Text>
            <View className="flex-row gap-sm items-start">
              <View className="flex-1">
                <FormField
                  label=""
                  placeholder="10 digit number"
                  keyboardType="phone-pad"
                  autoCapitalize="none"
                  maxLength={10}
                  value={username}
                  error={usernameError}
                  onBlur={() => setUsernameError(validateMobile(username))}
                  /* Digits only — phone-pad still offers + * # on some
                     keyboards, so maxLength alone does not keep the value
                     numeric. */
                  onChangeText={(text) => {
                    setUsername(text.replace(/\D/g, ''));
                    if (usernameError) setUsernameError(null);
                  }}
                />
              </View>
              {otpStatus === 'verified' ? (
                <View className="h-field px-md rounded-xl bg-mint-soft items-center justify-center">
                  <Text className="text-label text-mint-strong">✓ Verified</Text>
                </View>
              ) : null}
            </View>
          </View>

          {notificationsEnabled === false && otpStatus !== 'verified' ? (
            <Text className="text-caption text-red-strong">
              Notifications are turned off for GenzFeast. Please enable them in your phone's Settings so you
              can receive your registration OTP.
            </Text>
          ) : null}

          <PasswordInput
            label="Password"
            placeholder="Min 8 characters"
            value={password}
            onChangeText={setPassword}
          />

          {/* "I am a…" — the registrant's Category. Required for a Student,
              which is why it is a visible chip row rather than a dropdown. */}
          {loadingOptions ? (
            <ActivityIndicator />
          ) : (
            <>
              <View className="gap-sm">
                <Text className="text-label text-text-body">I am a…</Text>
                <View className="flex-row flex-wrap">
                  {categories.map((c) => (
                    <CategoryChip
                      key={c.id}
                      label={c.name}
                      selected={categoryId === c.id}
                      onPress={() => setCategoryId(c.id)}
                    />
                  ))}
                </View>
              </View>

              {departments.length > 0 ? (
                <View className="gap-sm">
                  <Text className="text-label text-text-body">
                    Department <Text className="text-caption text-text-secondary">(optional)</Text>
                  </Text>
                  <View className="flex-row flex-wrap">
                    {departments.map((d) => (
                      <CategoryChip
                        key={d.id}
                        label={d.name}
                        selected={departmentId === d.id}
                        onPress={() => setDepartmentId(departmentId === d.id ? null : d.id)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </>
          )}

          {/* Gender is REQUIRED by the API but absent from the artboard
              (research R6). Kept, and rendered in the artboard's own
              segmented-chip pattern so it does not look bolted on. */}
          <View className="gap-sm">
            <Text className="text-label text-text-body">Gender</Text>
            <View className="flex-row flex-wrap">
              {GENDER_OPTIONS.map((option) => (
                <CategoryChip
                  key={option.value}
                  label={option.label}
                  selected={gender === option.value}
                  onPress={() => setGender(option.value)}
                />
              ))}
            </View>
          </View>

          <FormField
            label="Email"
            placeholder="Email id"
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

          {otpStatus === 'sent' ? (
            <View className="gap-xs">
              <Text className="text-label text-text-body">Verification code</Text>
              <OtpInput onComplete={setCode} error={Boolean(otpError)} editable={!otpBusy} />
            </View>
          ) : null}

          {otpMessage ? <Text className="text-caption text-text-secondary">{otpMessage}</Text> : null}
          {otpError ? <Text className="text-caption text-red-strong">{otpError}</Text> : null}
          {errorMessage ? <Text className="text-body text-red-strong">{errorMessage}</Text> : null}
        </View>

        <View className="gap-sm">
          <PrimaryButton
            label={primaryButton.label}
            onPress={primaryButton.onPress}
            loading={primaryButton.loading}
            disabled={primaryButton.disabled}
          />
          {otpStatus === 'sent' ? (
            <Pressable
              onPress={otpBusy ? undefined : handleSendOtp}
              className="min-h-touch justify-center items-center"
              accessibilityRole="button"
            >
              <Text className="text-label-lg text-link">Resend code</Text>
            </Pressable>
          ) : null}
          {otpStatus !== 'verified' ? (
            <Pressable
              onPress={submitting ? undefined : () => submitRegistration(undefined)}
              className="min-h-touch justify-center items-center"
              accessibilityRole="button"
            >
              <Text className="text-label-lg text-text-secondary">Skip for now</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Screen>
  );
}
