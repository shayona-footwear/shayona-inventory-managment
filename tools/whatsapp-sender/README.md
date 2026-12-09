# WhatsApp sender (office PC)

Sends the shopkeeper's WhatsApp receipt when a salesman records money with **Collect**, and a
correction when the office marks it **Not handed over**. It sends from the shop's own WhatsApp
as a *linked device*, the way the old ERP sends bills.

The app only puts the messages in a queue. This program picks them up and sends them. It must be
running on this PC for receipts to go out. While it's off, asleep or without internet, receipts
wait in the queue and go out once it's back. Messages older than 30 days are not sent.

Everything you might change is in the app, under **Master → Settings**:

- **Test or parties:** whether receipts go to the shop's own WhatsApp or to the party's mobile.
- **Sending hours and daily limit.**
- **The Gmail** this program watches. It is the same Gmail that emails bills.
- **Link WhatsApp / Link again:** the QR to scan appears right there in Settings.

## How it behaves

- **When it checks:** a short "wake" email arrives in the shop's Gmail within seconds of each
  Collect, and also after each change in Settings. The program checks when that email arrives,
  when it starts, and when sending hours begin. It never checks the app on a timer, so the
  database can sleep (Neon Free plan). Only while Gmail can't be reached does it check once an
  hour, during sending hours.
- **Pace:** one message every 20–40 seconds, only inside the sending hours (default 9:00–21:00 India
  time), up to the daily limit (default 300). Receipts saved outside those hours go out when
  sending hours begin.
- **No repeats:** `sent.json` records every message already sent.
- **Status in the app:**
  - Payments → Collections shows *WhatsApp: Sent / Waiting for the office PC / Not sent*. When
    a message is *Not sent*, the office can press **Resend WhatsApp**.
  - Master → Settings shows the linked number, how many receipts are waiting, and the last one
    sent.

## Linking WhatsApp (and linking again)

1. In the app, open **Master → Settings → Link WhatsApp**. If WhatsApp is already linked, the
   button is **Link again**.
2. Within a few seconds this PC logs out of WhatsApp and a QR appears in Settings. The same QR
   is in `qr.png` in this folder.
3. On the shop phone, open WhatsApp → **Linked devices** → **Link a device**, and scan it.
   Settings then shows **Linked**.

The QR is shown for 3 minutes. If nobody scans it, press the button again. Use this after
WhatsApp logs the PC out (it was removed from Linked devices, or the phone was offline for about
14 days), or to switch to another number.

## First setup

1. Install Node.js 20 or newer.
2. In this folder, run `npm install`.
3. Create a file called `.env` in this folder. Never share or commit it.

   ```
   APP_URL=https://shayona-footwear.vercel.app
   SENDER_TOKEN=<the same value as WHATSAPP_SENDER_TOKEN in the app>
   # Only until the app has the Gmail (Master → Settings):
   # GMAIL_USER=...   GMAIL_APP_PASSWORD=...
   ```

4. Run `npm start`. A QR code appears here, in `qr.png` and in Master → Settings. Scan it as in
   step 3 above. The window then shows `WhatsApp connected as +91…`.
5. Start it with Windows: run `powershell -ExecutionPolicy Bypass -File install-startup.ps1`.
   This adds a task that starts the sender hidden whenever you sign in to this PC.

## Everyday

- **Log:** `sender.log` in this folder shows what went out and any problems.
- **Stop it:** Task Manager → end the `node.exe` process running `sender.mjs`, or run
  `schtasks /End /TN "Shayona WhatsApp sender"`.
- **Its own files (never commit them):**
  - `state.json`: settings from the app, including the Gmail password.
  - `auth/`: the WhatsApp login.
  - `sent.json`: what has already been sent.

## Risk

This is not WhatsApp's official business API. WhatsApp can ban a number it thinks is sending
spam. To keep the risk low, the sender sends only receipts to parties in the master list, spaces
the messages out, sends only during the day, and never sends promotions.
