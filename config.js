// Cloud sync settings for this build. These are public identifiers, not secrets: a Firebase web API key and an
// OAuth client ID ship inside every client by design. Access is enforced by firestore.rules.
// Leave any value empty to build without cloud sync (everything stays local). See README "Cloud sync setup".
export const FIREBASE = { apiKey: '', projectId: '' };
export const GOOGLE_CLIENT_ID = '';
