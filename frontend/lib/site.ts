// Links that exist only once the app is published. A null link is left out of
// the page (or points to the setup guide), so nothing leads nowhere.
export const INSTALL_URL: string | null = null;
export const VIDEO_URL: string | null = null;
export const REPO_URL: string | null = null;

/** Where "add it to your site" goes until there is an install link. */
export const ADD_URL = INSTALL_URL ?? '/how-it-works#set-up';
