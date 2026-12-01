export interface LoginContextCopy {
  description: string;
  emailLabel: string;
  heading: string;
  invalidCredentials: string;
  submitLabel: string;
  submittingLabel: string;
}

const defaultLoginCopy: LoginContextCopy = {
  description: "Sign in with the account issued by your clinic director.",
  emailLabel: "Email address",
  heading: "Welcome back",
  invalidCredentials:
    "The email or password is incorrect. Please wait and try again.",
  submitLabel: "Sign in",
  submittingLabel: "Signing in...",
};

const emailConfirmationLoginCopy: LoginContextCopy = {
  description:
    "Use your current (old) sign-in email and existing password. Your proposed new email will not work until confirmation is complete.",
  emailLabel: "Current sign-in email (old email)",
  heading: "Sign in to confirm your email change",
  invalidCredentials:
    "The current sign-in email or password is incorrect. Use the email you sign in with now, not the proposed new email.",
  submitLabel: "Sign in and continue confirmation",
  submittingLabel: "Signing in...",
};

export function loginContextFor(nextPath: string | null): LoginContextCopy {
  return nextPath === "/confirm-email"
    ? emailConfirmationLoginCopy
    : defaultLoginCopy;
}
