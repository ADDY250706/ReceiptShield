import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
  Pencil,
  ShieldCheck,
  User,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { getUserProfile, updateUserProfile } from '../services/api';

function formatCreationDate(raw) {
  if (!raw) return 'Not available';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return 'Not available';
  return new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

function isSafePhotoUrl(url) {
  const trimmed = (url || '').trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function SettingsPage() {
  const { showToast } = useToast();
  const {
    user,
    isConfigured,
    updateUserProfileInfo,
    changeUserEmail,
    resendVerificationEmail,
    sendPasswordReset,
  } = useAuth();

  // Backend profile integration state
  const [backendProfileAvailable, setBackendProfileAvailable] = useState(true);
  const [backendNotice, setBackendNotice] = useState('');
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [avatarLoadError, setAvatarLoadError] = useState(false);

  // Saved values
  const [savedExtra, setSavedExtra] = useState({ gender: '', phoneNumber: '' });

  // Edit mode state
  const [editingProfile, setEditingProfile] = useState(false);
  const [fullName, setFullName] = useState(user?.displayName || '');
  const [photoUrl, setPhotoUrl] = useState(user?.photoURL || '');
  const [gender, setGender] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [profileErrors, setProfileErrors] = useState({
    fullName: '',
    photoUrl: '',
    phoneNumber: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileBanner, setProfileBanner] = useState(null);

  // Email change state
  const [newEmail, setNewEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [sendingEmailChange, setSendingEmailChange] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null);
  const [resendingVerify, setResendingVerify] = useState(false);

  // Password reset state
  const [resetEmail, setResetEmail] = useState(user?.email || '');
  const [resetError, setResetError] = useState('');
  const [sendingReset, setSendingReset] = useState(false);
  const [resetStatus, setResetStatus] = useState(null);

  useEffect(() => {
    setFullName(user?.displayName || '');
    setPhotoUrl(user?.photoURL || '');
    setAvatarLoadError(false);
    setResetEmail((prev) => prev || user?.email || '');
  }, [user?.displayName, user?.photoURL, user?.email]);

  const loadBackendProfile = useCallback(async () => {
    setLoadingProfile(true);
    try {
      const data = await getUserProfile();
      const loadedGender = data?.gender || '';
      const loadedPhone = data?.phone_number || data?.phone || '';
      setSavedExtra({ gender: loadedGender, phoneNumber: loadedPhone });
      setGender(loadedGender);
      setPhoneNumber(loadedPhone);
      if (data?.full_name && !user?.displayName) {
        setFullName(data.full_name);
      }
      setBackendProfileAvailable(true);
      setBackendNotice('');
    } catch (err) {
      console.error('Backend profile endpoint unavailable:', err);
      setBackendProfileAvailable(false);
      if (err?.status === 404 || err?.code === 'NOT_FOUND') {
        setBackendNotice(
          'Additional profile fields (gender and phone number) require the backend profile endpoint (/api/profile), which is not available on the server yet. Name, photo, email, and password changes save directly via Firebase.'
        );
      } else {
        setBackendNotice(
          'Unable to reach the backend profile service right now. Firebase profile fields (name, photo, email verification, and password reset) remain active.'
        );
      }
    } finally {
      setLoadingProfile(false);
    }
  }, [user?.displayName]);

  useEffect(() => {
    loadBackendProfile();
  }, [loadBackendProfile]);

  function startEditing() {
    setFullName(user?.displayName || '');
    setPhotoUrl(user?.photoURL || '');
    setGender(savedExtra.gender);
    setPhoneNumber(savedExtra.phoneNumber);
    setProfileErrors({ fullName: '', photoUrl: '', phoneNumber: '' });
    setProfileBanner(null);
    setEditingProfile(true);
  }

  function cancelEditing() {
    setFullName(user?.displayName || '');
    setPhotoUrl(user?.photoURL || '');
    setGender(savedExtra.gender);
    setPhoneNumber(savedExtra.phoneNumber);
    setProfileErrors({ fullName: '', photoUrl: '', phoneNumber: '' });
    setEditingProfile(false);
  }

  function validateProfileForm() {
    const errs = { fullName: '', photoUrl: '', phoneNumber: '' };
    if (!fullName.trim()) {
      errs.fullName = 'Please enter your full name.';
    } else if (fullName.trim().length > 80) {
      errs.fullName = 'Full name must be 80 characters or fewer.';
    }

    if (photoUrl.trim() && !isSafePhotoUrl(photoUrl)) {
      errs.photoUrl = 'Enter a valid https:// image URL or leave blank.';
    }

    const trimmedPhone = phoneNumber.trim();
    if (trimmedPhone && !/^\+?[0-9()\-\s]{7,20}$/.test(trimmedPhone)) {
      errs.phoneNumber = 'Enter a valid phone number (7–20 digits/characters).';
    }

    setProfileErrors(errs);
    return !errs.fullName && !errs.photoUrl && !errs.phoneNumber;
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    if (savingProfile) return;
    setProfileBanner(null);

    if (!validateProfileForm()) return;

    setSavingProfile(true);
    try {
      await updateUserProfileInfo({
        displayName: fullName.trim(),
        photoURL: photoUrl.trim(),
      });

      let extraSaved = false;
      if (backendProfileAvailable) {
        await updateUserProfile({
          full_name: fullName.trim(),
          photo_url: photoUrl.trim() || null,
          gender: gender.trim() || null,
          phone_number: phoneNumber.trim() || null,
        });
        setSavedExtra({ gender: gender.trim(), phoneNumber: phoneNumber.trim() });
        extraSaved = true;
      }

      setAvatarLoadError(false);
      setEditingProfile(false);
      const message = extraSaved
        ? 'Profile changes saved.'
        : 'Name and profile picture updated via Firebase.';
      setProfileBanner({ tone: 'success', message });
      showToast(message);
    } catch (err) {
      console.error('Failed to save profile:', err);
      const message =
        err?.message || 'Could not save your profile changes right now. Please try again.';
      setProfileBanner({ tone: 'error', message });
      showToast(message, 'error');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleEmailChangeSubmit(e) {
    e.preventDefault();
    if (sendingEmailChange) return;
    setEmailError('');
    setEmailStatus(null);

    const trimmed = newEmail.trim();
    if (!trimmed) {
      setEmailError('Please enter a new email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError('Enter a valid email address.');
      return;
    }
    if (trimmed.toLowerCase() === (user?.email || '').toLowerCase()) {
      setEmailError('New email must be different from your current email.');
      return;
    }

    setSendingEmailChange(true);
    try {
      await changeUserEmail(trimmed);
      setNewEmail('');
      const msg =
        'Verification link sent to your new email address. Click the link in your inbox to complete the email update.';
      setEmailStatus({ tone: 'success', message: msg });
      showToast('Verification link sent.');
    } catch (err) {
      console.error('Email change failed:', err);
      const msg = err?.message || 'Unable to start email verification right now.';
      setEmailStatus({ tone: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setSendingEmailChange(false);
    }
  }

  async function handleResendVerification() {
    if (resendingVerify) return;
    setEmailStatus(null);
    setResendingVerify(true);
    try {
      await resendVerificationEmail();
      const msg = 'Verification email sent to your current address.';
      setEmailStatus({ tone: 'success', message: msg });
      showToast(msg);
    } catch (err) {
      console.error('Resend verification failed:', err);
      const msg = err?.message || 'Unable to send verification email right now.';
      setEmailStatus({ tone: 'error', message: msg });
    } finally {
      setResendingVerify(false);
    }
  }

  async function handlePasswordResetSubmit(e) {
    e.preventDefault();
    if (sendingReset) return;
    setResetError('');
    setResetStatus(null);

    const trimmed = resetEmail.trim();
    if (!trimmed) {
      setResetError('Please enter your account email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setResetError('Enter a valid email address.');
      return;
    }

    setSendingReset(true);
    try {
      await sendPasswordReset(trimmed);
      const msg = `Password reset email sent to ${trimmed}. Check your inbox to choose a new password.`;
      setResetStatus({ tone: 'success', message: msg });
      showToast('Password reset email sent.');
    } catch (err) {
      console.error('Password reset failed:', err);
      const msg = err?.message || 'Unable to send password reset email right now.';
      setResetStatus({ tone: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setSendingReset(false);
    }
  }

  const displayName = user?.displayName || 'Not set';
  const email = user?.email || 'Not available';
  const createdText = formatCreationDate(user?.metadata?.creationTime);
  const activePhotoUrl = editingProfile ? photoUrl.trim() : user?.photoURL || '';
  const showPhoto = Boolean(activePhotoUrl && isSafePhotoUrl(activePhotoUrl) && !avatarLoadError);
  const initial = (user?.displayName?.[0] || user?.email?.[0] || 'U').toUpperCase();

  return (
    <AppShell
      title="Settings"
      subtitle="Manage your profile details, email verification, and password reset."
    >
      <div className="max-w-[880px] space-y-6">
        {/* A. Profile section */}
        <section className="rs-card p-6 sm:p-7" aria-labelledby="profile-heading">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-line">
            <div className="flex items-center gap-4 min-w-0">
              {showPhoto ? (
                <img
                  src={activePhotoUrl}
                  alt={displayName}
                  onError={() => setAvatarLoadError(true)}
                  className="h-16 w-16 rounded-full object-cover border border-line bg-soft shrink-0"
                />
              ) : (
                <div
                  className="h-16 w-16 rounded-full bg-active-nav-bg text-active-nav-text border border-line flex items-center justify-center text-[22px] font-extrabold shrink-0"
                  aria-hidden="true"
                >
                  {initial}
                </div>
              )}

              <div className="min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 id="profile-heading" className="text-[19px] font-bold text-ink truncate">
                    {displayName}
                  </h2>
                  <StatusPill
                    label={user?.emailVerified ? 'Verified email' : 'Unverified email'}
                    tone={user?.emailVerified ? 'green' : 'amber'}
                    showIcon
                  />
                </div>
                <p className="mt-1 text-[14px] text-muted truncate">{email}</p>
                <p className="mt-1 inline-flex items-center gap-1.5 text-[12px] text-muted">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  Account created: {createdText}
                </p>
              </div>
            </div>

            {!editingProfile && (
              <button
                type="button"
                onClick={startEditing}
                disabled={loadingProfile || !isConfigured}
                className="rs-btn-secondary !py-2.5 !px-4 text-[14px] shrink-0"
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Edit profile
              </button>
            )}
          </div>

          {backendNotice && (
            <div
              role="status"
              className="mt-5 rounded-[14px] border border-[var(--dot-amber)]/35 bg-[var(--warning-bg)]/70 px-4 py-3 text-[13px] text-[var(--warning-text)] flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{backendNotice}</span>
              </div>
              <button
                type="button"
                onClick={loadBackendProfile}
                className="text-[12px] font-semibold underline shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {profileBanner && (
            <div
              role={profileBanner.tone === 'error' ? 'alert' : 'status'}
              className={`mt-5 rounded-[14px] border px-4 py-3 text-[13px] flex items-center gap-2.5 ${
                profileBanner.tone === 'error'
                  ? 'border-[var(--dot-red)]/35 bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : 'border-[var(--dot-green)]/35 bg-[var(--success-bg)] text-[var(--success-text)]'
              }`}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{profileBanner.message}</span>
            </div>
          )}

          {loadingProfile ? (
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4" aria-label="Loading profile">
              {[1, 2, 3, 4].map((idx) => (
                <div key={idx} className="h-16 rounded-[14px] bg-soft animate-pulse" />
              ))}
            </div>
          ) : editingProfile ? (
            <form onSubmit={handleSaveProfile} noValidate className="mt-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label htmlFor="settings-fullname" className="block text-[14px] font-medium text-ink">
                    Full name
                  </label>
                  <input
                    id="settings-fullname"
                    type="text"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      if (profileErrors.fullName) {
                        setProfileErrors((prev) => ({ ...prev, fullName: '' }));
                      }
                    }}
                    placeholder="Alex Morgan"
                    aria-invalid={Boolean(profileErrors.fullName)}
                    aria-describedby={profileErrors.fullName ? 'settings-fullname-err' : undefined}
                    className="mt-1.5 rs-input"
                  />
                  {profileErrors.fullName && (
                    <p id="settings-fullname-err" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                      {profileErrors.fullName}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="settings-photourl" className="block text-[14px] font-medium text-ink">
                    Profile picture URL (optional)
                  </label>
                  <input
                    id="settings-photourl"
                    type="url"
                    value={photoUrl}
                    onChange={(e) => {
                      setPhotoUrl(e.target.value);
                      setAvatarLoadError(false);
                      if (profileErrors.photoUrl) {
                        setProfileErrors((prev) => ({ ...prev, photoUrl: '' }));
                      }
                    }}
                    placeholder="https://example.com/avatar.jpg"
                    aria-invalid={Boolean(profileErrors.photoUrl)}
                    aria-describedby={profileErrors.photoUrl ? 'settings-photourl-err' : undefined}
                    className="mt-1.5 rs-input"
                  />
                  {profileErrors.photoUrl && (
                    <p id="settings-photourl-err" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                      {profileErrors.photoUrl}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="settings-gender" className="block text-[14px] font-medium text-ink">
                    Gender (optional)
                  </label>
                  <select
                    id="settings-gender"
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    disabled={!backendProfileAvailable}
                    className="mt-1.5 rs-input disabled:opacity-60"
                  >
                    <option value="">Prefer not to say</option>
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Non-binary">Non-binary</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="settings-phone" className="block text-[14px] font-medium text-ink">
                    Phone number (optional)
                  </label>
                  <input
                    id="settings-phone"
                    type="tel"
                    value={phoneNumber}
                    disabled={!backendProfileAvailable}
                    onChange={(e) => {
                      setPhoneNumber(e.target.value);
                      if (profileErrors.phoneNumber) {
                        setProfileErrors((prev) => ({ ...prev, phoneNumber: '' }));
                      }
                    }}
                    placeholder="+1 555 010 2030"
                    aria-invalid={Boolean(profileErrors.phoneNumber)}
                    aria-describedby={profileErrors.phoneNumber ? 'settings-phone-err' : undefined}
                    className="mt-1.5 rs-input disabled:opacity-60"
                  />
                  {profileErrors.phoneNumber && (
                    <p id="settings-phone-err" className="mt-1.5 text-[12px] text-[var(--danger-text)]">
                      {profileErrors.phoneNumber}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={cancelEditing}
                  disabled={savingProfile}
                  className="rs-btn-secondary"
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingProfile} className="rs-btn-primary">
                  {savingProfile && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {savingProfile ? 'Saving changes…' : 'Save changes'}
                </button>
              </div>
            </form>
          ) : (
            <dl className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-[14px] border border-line bg-bg/60 p-4">
                <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                  Full name
                </dt>
                <dd className="mt-1.5 text-[15px] font-semibold text-ink">{displayName}</dd>
              </div>

              <div className="rounded-[14px] border border-line bg-bg/60 p-4">
                <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                  Email address
                </dt>
                <dd className="mt-1.5 text-[15px] font-semibold text-ink break-all">{email}</dd>
              </div>

              <div className="rounded-[14px] border border-line bg-bg/60 p-4">
                <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                  Gender
                </dt>
                <dd className="mt-1.5 text-[15px] font-medium text-ink">
                  {savedExtra.gender || (backendProfileAvailable ? 'Not set' : 'Requires /api/profile')}
                </dd>
              </div>

              <div className="rounded-[14px] border border-line bg-bg/60 p-4">
                <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                  Phone number
                </dt>
                <dd className="mt-1.5 text-[15px] font-medium text-ink">
                  {savedExtra.phoneNumber ||
                    (backendProfileAvailable ? 'Not set' : 'Requires /api/profile')}
                </dd>
              </div>

              <div className="rounded-[14px] border border-line bg-bg/60 p-4 sm:col-span-2">
                <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                  Account created
                </dt>
                <dd className="mt-1.5 text-[15px] font-medium text-ink inline-flex items-center gap-2">
                  <User className="h-4 w-4 text-muted" aria-hidden="true" />
                  {createdText}
                </dd>
              </div>
            </dl>
          )}
        </section>

        {/* Email verification & update */}
        <section className="rs-card p-6 sm:p-7" aria-labelledby="email-settings-heading">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-3">
              <span className="h-10 w-10 rounded-[12px] bg-soft text-primary dark:text-active-nav-text flex items-center justify-center shrink-0">
                <Mail className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 id="email-settings-heading" className="text-[17px] font-bold text-ink">
                  Email &amp; verification
                </h2>
                <p className="mt-0.5 text-[13px] text-muted">
                  Email changes require verifying the new address via Firebase before updating your sign-in email.
                </p>
              </div>
            </div>

            {!user?.emailVerified && (
              <button
                type="button"
                disabled={resendingVerify || !isConfigured}
                onClick={handleResendVerification}
                className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
              >
                {resendingVerify ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Resend verification email
              </button>
            )}
          </div>

          {emailStatus && (
            <div
              role={emailStatus.tone === 'error' ? 'alert' : 'status'}
              className={`mt-5 rounded-[14px] border px-4 py-3 text-[13px] ${
                emailStatus.tone === 'error'
                  ? 'border-[var(--dot-red)]/35 bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : 'border-[var(--dot-green)]/35 bg-[var(--success-bg)] text-[var(--success-text)]'
              }`}
            >
              {emailStatus.message}
            </div>
          )}

          <form onSubmit={handleEmailChangeSubmit} noValidate className="mt-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="flex-1">
                <label htmlFor="settings-new-email" className="block text-[14px] font-medium text-ink">
                  New email address
                </label>
                <input
                  id="settings-new-email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => {
                    setNewEmail(e.target.value);
                    if (emailError) setEmailError('');
                  }}
                  placeholder="name@company.com"
                  aria-invalid={Boolean(emailError)}
                  aria-describedby={emailError ? 'settings-new-email-err' : undefined}
                  disabled={!isConfigured}
                  className="mt-1.5 rs-input"
                />
              </div>
              <button
                type="submit"
                disabled={sendingEmailChange || !isConfigured}
                className="rs-btn-secondary shrink-0"
              >
                {sendingEmailChange && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                Send verification link
              </button>
            </div>
            {emailError && (
              <p id="settings-new-email-err" className="text-[12px] text-[var(--danger-text)]">
                {emailError}
              </p>
            )}
          </form>
        </section>

        {/* B. Password Reset */}
        <section className="rs-card p-6 sm:p-7" aria-labelledby="password-reset-heading">
          <div className="flex items-start gap-3">
            <span className="h-10 w-10 rounded-[12px] bg-soft text-primary dark:text-active-nav-text flex items-center justify-center shrink-0">
              <KeyRound className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 id="password-reset-heading" className="text-[17px] font-bold text-ink">
                Password reset
              </h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Send a password reset email through Firebase Authentication to update your password securely.
              </p>
            </div>
          </div>

          {resetStatus && (
            <div
              role={resetStatus.tone === 'error' ? 'alert' : 'status'}
              className={`mt-5 rounded-[14px] border px-4 py-3 text-[13px] ${
                resetStatus.tone === 'error'
                  ? 'border-[var(--dot-red)]/35 bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : 'border-[var(--dot-green)]/35 bg-[var(--success-bg)] text-[var(--success-text)]'
              }`}
            >
              {resetStatus.message}
            </div>
          )}

          <form onSubmit={handlePasswordResetSubmit} noValidate className="mt-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="flex-1">
                <label htmlFor="settings-reset-email" className="block text-[14px] font-medium text-ink">
                  Account email
                </label>
                <input
                  id="settings-reset-email"
                  type="email"
                  value={resetEmail}
                  onChange={(e) => {
                    setResetEmail(e.target.value);
                    if (resetError) setResetError('');
                  }}
                  placeholder="you@company.com"
                  aria-invalid={Boolean(resetError)}
                  aria-describedby={resetError ? 'settings-reset-email-err' : undefined}
                  disabled={!isConfigured}
                  className="mt-1.5 rs-input"
                />
              </div>
              <button
                type="submit"
                disabled={sendingReset || !isConfigured}
                className="rs-btn-primary shrink-0"
              >
                {sendingReset && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {sendingReset ? 'Sending…' : 'Send password reset email'}
              </button>
            </div>
            {resetError && (
              <p id="settings-reset-email-err" className="text-[12px] text-[var(--danger-text)]">
                {resetError}
              </p>
            )}
          </form>
        </section>
      </div>
    </AppShell>
  );
}
