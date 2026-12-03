// Cloud sync settings for this build. These are public identifiers, not secrets: a Firebase web API key and an
// OAuth client ID ship inside every client by design. Access is enforced by firestore.rules.
// Leave any value empty to build without cloud sync (everything stays local). See README "Cloud sync setup".
export const FIREBASE = { apiKey: 'AIzaSyA_hmpsyXakyGzBE7_eDWi0QwSIrJdyySo', projectId: 'tabsync-ny3de' };
export const GOOGLE_CLIENT_ID = '996939625368-5oglndvl34po6l3jsmgibmvca9evvocg.apps.googleusercontent.com';
