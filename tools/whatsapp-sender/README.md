# WhatsApp sender (office PC)

Sends the shopkeeper's WhatsApp receipt when a salesman records money with **Collect**, and a
correction when the office marks it **Not handed over**. It sends from the shop's own WhatsApp
as a *linked device*, the way the old ERP sends bills.

The app only puts the messages in a queue. This program picks them up and sends them. It must be
running on this PC for receipts to go out. While it's off, receipts wait in the queue and go out
when it starts again (or when the internet comes back). Messages older than 30 days are not sent.

## How it behaves

- **When it checks:** a short "wake" email arrives in the shop's Gmail within seconds of each
  Collect. The program checks when that email arrives, when it starts, and at 9:00. It never
  checks the app on a timer, so the database can sleep (Neon Free plan).
- **Pace:** one message every 20–40 seconds, only between 9:00 and 21:00 India time, at most 300
  a day. Receipts saved at night go out at 9:00.
- **No repeats:** `sent.json` records every message already sent.
- **Status in the app:** Payments → Collections shows *WhatsApp: Sent / Waiting for the office PC /
  Not sent*. When a message is *Not sent*, the office can press **Resend WhatsApp**.

## Test mode

Until the app has `WHATSAPP_TO_PARTIES=on`, every message goes to the shop's own WhatsApp
("Message yourself") with `[TEST — would go to +91 …]` at the top. No shopkeeper gets anything.

## First setup

1. Install Node.js 20 or newer.
2. In this folder, run `npm install`.
3. Create a file called `.env` in this folder. Never share or commit it.

   ```
   APP_URL=https://shayona-footwear.vercel.app
   SENDER_TOKEN=<the same value as WHATSAPP_SENDER_TOKEN in the app>
   GMAIL_USER=<the bill-email Gmail address from Master → Bill template>
   GMAIL_APP_PASSWORD=<that Gmail's 16-letter app password>
   # optional: SEND_FROM=9  SEND_TO=21  DAILY_LIMIT=300
   ```

4. Run `npm start`. A QR code appears; it is also saved as `qr.png` in this folder.
5. On the shop phone, open WhatsApp → **Linked devices** → **Link a device**, and scan the QR.
   The window shows `WhatsApp connected as +91…`.
6. Start it with Windows: run `powershell -ExecutionPolicy Bypass -File install-startup.ps1`.
   This adds a task that starts the sender hidden whenever you sign in to this PC.

## Everyday

- **Log:** `sender.log` in this folder shows what went out and any problems.
- **Logged out:** if WhatsApp logs this PC out (it was removed from Linked devices, or the phone
  stayed offline for about 14 days), delete the `auth` folder and run `npm start` again to scan a
  new QR.
- **Stop it:** Task Manager → end the `node.exe` process running `sender.mjs`, or run
  `schtasks /End /TN "Shayona WhatsApp sender"`.

## Risk

This is not WhatsApp's official business API. WhatsApp can ban a number it thinks is sending
spam. To keep the risk low, the sender sends only receipts to parties in the master list, spaces
the messages out, sends only during the day, and never sends promotions.
