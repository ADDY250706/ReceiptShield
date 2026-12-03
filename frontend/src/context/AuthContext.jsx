import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  getRedirectResult,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { auth, googleProvider, isFirebaseConfigured } from '../services/firebase';
import { clearReceiptCache, registerUnauthorizedHandler } from '../services/api';

const AuthContext = createContext(null);
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export function mapFirebaseAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password.';
    case 'auth/user-not-found':
      return 'No account found with that email address.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password should be at least 6 characters.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in window was closed before completing.';
    case 'auth/popup-blocked':
      return 'Popup was blocked by your browser. Redirecting to sign in...';
    case 'auth/network-request-failed':
      return 'Network error. Please check your connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/requires-recent-login':
      return 'For your security, please sign out and log back in before changing your email.';
    case 'auth/operation-not-allowed':
      return 'This email update method requires email verification first.';
    default:
      return 'Unable to complete that request right now. Please try again.';
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [, setProfileRevision] = useState(0);
  const [initializing, setInitializing] = useState(isFirebaseConfigured);
  const [authNotice, setAuthNotice] = useState('');
  const idleTimerRef = useRef(null);

  const logout = useCallback(async (noticeMessage = '') => {
    clearReceiptCache();
    if (noticeMessage) {
      setAuthNotice(noticeMessage);
    }
    if (auth) {
      try {
        await signOut(auth);
      } catch {
        // Ensure local user state clears cleanly
      }
    }
    setUser(null);
  }, []);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      logout('Your session has expired. Please log in again.');
    });
    return () => registerUnauthorizedHandler(null);
  }, [logout]);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setInitializing(false);
      return undefined;
    }

    getRedirectResult(auth).catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setInitializing(false);
    });

    return () => unsubscribe();
  }, []);

  // 30-minute idle timeout while signed in
  useEffect(() => {
    if (!user) {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      return undefined;
    }

    const resetTimer = () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        logout('You were signed out after 30 minutes of inactivity.');
      }, IDLE_TIMEOUT_MS);
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      events.forEach((evt) => window.removeEventListener(evt, resetTimer));
    };
  }, [user, logout]);

  const signInWithGoogle = useCallback(async () => {
    if (!auth || !googleProvider) {
      throw new Error('Authentication is not configured.');
    }
    setAuthNotice('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      if (err?.code === 'auth/popup-blocked') {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const signInWithEmail = useCallback(async (email, password) => {
    if (!auth) {
      throw new Error('Authentication is not configured.');
    }
    setAuthNotice('');
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const signUpWithEmail = useCallback(async (email, password, displayName = '') => {
    if (!auth) {
      throw new Error('Authentication is not configured.');
    }
    setAuthNotice('');
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      if (cred.user) {
        const trimmedName = typeof displayName === 'string' ? displayName.trim() : '';
        if (trimmedName) {
          await updateProfile(cred.user, { displayName: trimmedName }).catch(() => {});
          setProfileRevision((prev) => prev + 1);
        }
        await sendEmailVerification(cred.user).catch(() => {});
      }
      return cred.user;
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const sendPasswordReset = useCallback(async (email) => {
    if (!auth) {
      throw new Error('Authentication is not configured.');
    }
    try {
      await sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const updateUserProfileInfo = useCallback(async ({ displayName, photoURL }) => {
    if (!auth?.currentUser) {
      throw new Error('Please sign in to update your profile.');
    }
    try {
      await updateProfile(auth.currentUser, {
        ...(displayName !== undefined ? { displayName: displayName.trim() } : {}),
        ...(photoURL !== undefined ? { photoURL: photoURL.trim() || null } : {}),
      });
      await auth.currentUser.reload().catch(() => {});
      setProfileRevision((prev) => prev + 1);
      return auth.currentUser;
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const changeUserEmail = useCallback(async (newEmail) => {
    if (!auth?.currentUser) {
      throw new Error('Please sign in to update your email.');
    }
    try {
      await verifyBeforeUpdateEmail(auth.currentUser, newEmail.trim());
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const resendVerificationEmail = useCallback(async () => {
    if (!auth?.currentUser) {
      throw new Error('Please sign in to send a verification email.');
    }
    try {
      await sendEmailVerification(auth.currentUser);
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const clearAuthNotice = useCallback(() => setAuthNotice(''), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        initializing,
        isConfigured: isFirebaseConfigured,
        authNotice,
        clearAuthNotice,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        updateUserProfileInfo,
        changeUserEmail,
        resendVerificationEmail,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
