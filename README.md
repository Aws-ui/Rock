# Rock Salon

Rock Salon is a booking app for customers, salon owners and the administrator who reviews new salon registrations.

![Rock Salon homepage with the Explore salons button](docs/homepage.jpg)

## Run locally

Use Node.js 24 or later. The app uses Node's built-in HTTP server and SQLite.

```sh
cp .env.example .env
```

Set `ADMIN_EMAIL` to the email you want to log in with and `ADMIN_PASSWORD` to a new password of at least 12 characters. The app creates the first admin account on startup when both are set. After the first successful start, you can remove the bootstrap values from `.env`. The admin account is stored in the database and later changes to the bootstrap values leave its password as originally set.

```sh
npm start
```

Open [Rock Salon](http://localhost:3000). Use a separate browser profile or sign out when switching between owner and admin accounts.

## Registration and booking

1. A salon owner opens the owner portal and registers an account with the salon's name, location and phone number. The salon starts pending review.
2. The administrator signs in through the admin portal, reviews the application and approves the salon. Approved salons appear in the public directory.
3. The owner adds services with a duration of 30, 60 or 90 minutes and a price in rupees. Service duration controls which appointments fit on the calendar.
4. A customer chooses a salon, service, date and available time. They enter their name and phone number to book as a guest. The appointment card shows the salon, service, time and booking reference. Customers can select **Print / Save PDF** to keep a copy. The owner sees the appointment in their dashboard.

Slots start every 30 minutes between 09:00 and 18:00 India Standard Time. Each salon has a single appointment calendar. The server checks for overlapping bookings when it saves an appointment.

## How authentication works

The frontend uses same-origin JSON API requests. Registration creates an owner account and a pending salon together. Login checks the submitted password against a salted scrypt hash. The server issues a random session token in the `rock_session` cookie, which is `HttpOnly` and `SameSite=Lax`. SQLite keeps the token's SHA-256 hash and its seven-day expiry. Each protected request resolves the session to a user and enforces the required role on the server. Approving a salon requires an admin session. Listing services and bookings in the owner dashboard uses the salon associated with the current owner. Logging out invalidates the session and clears the browser cookie. See [the API routes](server.mjs) and [authentication code](src/auth.mjs).

## Configuration

| Variable | Purpose |
| --- | --- |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Bootstrap the first admin. Set both for initial setup. |
| `HOST`, `PORT` | Listen address and port. Defaults to `0.0.0.0` and `3000`. |
| `DB_PATH` | SQLite file location. Defaults to `data/rock.sqlite`. Use a writable persistent volume for hosted installs. |
| `NODE_ENV` | Set to `production` to serve session cookies with the `Secure` attribute. |
| `APP_ORIGIN` | Set to the app's public HTTPS origin when running behind a reverse proxy. |

Use HTTPS for a hosted installation. Keep the `.env` file and database private. The database contains account details and customer contact information.
