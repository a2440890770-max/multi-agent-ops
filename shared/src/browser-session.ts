/** Browser runtime status is current-process state, never a platform publishing authorization. */
export interface BrowserSessionView {
  accountId: string;
  registrationVersion: number;
  sessionId: string | null;
  browserState: 'closed' | 'opening' | 'open' | 'closing' | 'failed' | 'unavailable';
  verificationMode: 'login_only';
  loginStatus: 'unverified' | 'awaiting_login' | 'logged_in' | 'unavailable';
  observedAccountId: null;
  checkedAt: string | null;
  bindingMatches: boolean;
  message: string;
  error: { code: string; message: string } | null;
}

export type BrowserSessionAction =
  'openBrowserSession' | 'closeBrowserSession' | 'checkBrowserSession';
