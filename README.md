# Chatoid — Real-Time Chat Rooms

A browser-based real-time room chat application using Firebase Authentication, Cloud Firestore and Firebase Storage.

## Features

- Create and join rooms with shareable room IDs.
- Anonymous Firebase Authentication.
- Live messaging, member presence and typing indicators.
- Emoji reactions, image sharing and message pagination.
- Search through loaded messages.
- PWA manifest and service worker.
- Responsive interface for desktop and mobile.

## Local development

Serve the repository root with a local static HTTP server. The frontend loads Firebase and UI libraries from their public CDNs.

Enable Firebase Anonymous Authentication and deploy the included Firestore and Storage rules before using the application. Review the rules and Firebase project configuration for your own project.

## GitHub Pages

The included Actions workflow deploys the static frontend from the repository root on pushes to `main`. GitHub Pages hosts only the client application; Firebase remains the external authentication, database and file-storage service.

## Security

Do not use this prototype for private or sensitive conversations without a complete security review. Enforce room membership, message ownership, field validation and storage access in Firebase Security Rules. Never rely on client-side checks as authorization. Add abuse controls, monitoring, retention policy and emulator-backed rules tests before production use.

The Firebase web configuration is public client configuration, not a secret. Restrict the project and protect all data with authentication and server-enforced rules.

## Files

- `index.html` — application shell and styles.
- `src/app.js` — chat behavior.
- `src/firebase.js` — Firebase initialization.
- `firestore.rules`, `storage.rules` — database and storage access rules.
- `firebase.json` — Firebase CLI configuration.
- `sw.js`, `manifest.json` — PWA support.

## License

See repository license information.
