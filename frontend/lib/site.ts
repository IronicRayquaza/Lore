// Links that exist only once the app is published. A null link is left out of
// the page (or points to the setup guide), so nothing leads nowhere.
export const INSTALL_URL: string | null = null;
export const VIDEO_URL: string | null = null;
export const REPO_URL: string | null = null;

/** Questions and problems go to the public repo's issues. */
export const HELP_URL = REPO_URL && `${REPO_URL}/issues`;

/** Where "add it to your site" goes until there is an install link. */
export const ADD_URL = INSTALL_URL ?? '/how-it-works#set-up';

/** The button only promises an install once there is one. */
export const ADD_LABEL = INSTALL_URL ? 'Add Lore to your Atlassian site' : 'See how to set it up';
