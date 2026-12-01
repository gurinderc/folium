# Setting Up Google OAuth 2.0 & Google Drive API for Folium

Folium connects directly from your browser/device to your Google Drive using **OAuth 2.0 with PKCE** and the narrow **`https://www.googleapis.com/auth/drive.file`** scope. There is no Folium server in the middle.

You only need a standard Google account to create your own free **OAuth Client ID**.

---

## Step 1: Create a Google Cloud Project

1. Open the [Google Cloud Console](https://console.cloud.google.com/).
2. Click the project selector at the top and choose **New Project**.
3. Name it `Folium Personal Notes` (or any name you prefer) and click **Create**.
4. Make sure the new project is selected.

## Step 2: Enable the Google Drive API

1. Go to **APIs & Services -> Library**.
2. Search for **Google Drive API**.
3. Click **Enable**.

## Step 3: Configure the OAuth Consent Screen

1. Go to **APIs & Services -> OAuth consent screen** (or **Google Auth platform**).
2. Choose **External** (for personal `@gmail.com` accounts) and click **Create**.
3. Fill in:
   - **App name:** `Folium`
   - **User support email:** your email
   - **Developer contact email:** your email
4. Under **Scopes**, click **Add or remove scopes** and add:
   - `https://www.googleapis.com/auth/drive.file`
   - `openid`, `email`, `profile`
5. Under **Test users**, add your own Google account email (this lets you sign in immediately without submitting the app for public Google verification).

## Step 4: Create an OAuth Client ID

1. Go to **APIs & Services -> Credentials** -> **Create Credentials -> OAuth client ID**.
2. For **Web / Local Browser (`npm run dev`)**:
   - Application type: **Web application**
   - Name: `Folium Web`
   - Authorised JavaScript origins: `http://localhost:1420` (and your hosted URL if deployed)
   - Authorised redirect URIs: `http://localhost:1420`
3. Copy the **Client ID** (looks like `123456789-abcdef.apps.googleusercontent.com`).
   - *Note:* Do **not** embed a Client Secret in client-side builds (`specs/v0.1.md` Section 10.2).

## Step 5: Configure Folium Locally

Create a `.env.local` file in the repository root (already ignored by `.gitignore`):

```env
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

Restart `npm run dev` and click **Sign in with Google** inside Folium.

> **Tip for Google Web Clients:** Google's Web OAuth token endpoint may require a client secret for Authorization Code exchange on "Web application" client types unless configured as a Desktop/Android/iOS client or using Google's Token Client. If Google rejects the PKCE token exchange without a secret on a Web client, create a **Desktop app** OAuth Client ID (for Tauri desktop) or enable implicit/token-client mode in browser testing — never commit secrets to git.
