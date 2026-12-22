# splitym

splitym is a shared expense ledger for hostel groups.

The app uses SQLite locally. When the `DATABASE_URL` environment variable is set, it uses PostgreSQL instead, which is the recommended setup for Railway hosting.

## Open the app

On Windows, double-click **Start splitym.cmd**. It starts the server and opens splitym in your browser. Keep the server window open while you use it.

You can also run `python server.py` in this folder and open [splitym](http://127.0.0.1:8765). The app requires Python 3.10 or newer. SQLite stores the data in `roomtab.sqlite3` alongside the server.

## Railway deployment

Create a Railway project with two services: the splitym app and PostgreSQL. Add this reference variable to the app service:

```text
DATABASE_URL=${{Postgres.DATABASE_URL}}
```

Railway uses `railway.json` to start the app with `python server.py`. After the first deployment, generate a public domain for the app service. The app service should use the private PostgreSQL URL; the database does not need to be publicly exposed.

To copy the existing local SQLite data into Railway PostgreSQL, set `DATABASE_URL` to the Railway connection URL locally and run:

```bash
python migrate_sqlite_to_postgres.py
```

The migration is optional. If you skip it, Railway starts with an empty ledger.

## Share a group

Choose **Create a group** from the welcome screen. Choose **Invite** to see the group code. Each friend opens the same splitym server, selects **Join with a code**, and creates their own sign-in. Keep the group code, name and password to sign in again.

Open your profile to see your groups. **Create a group** and **Join with a code** add another membership to your current account. Use **Sign in to a group** to link groups from another account by entering its group credentials. Select a group in your profile to switch to it. You can sign back in with the credentials for any group you still belong to.

Open the active group’s member list and choose **Delete / leave group** to remove it from your account. The shared ledger and recorded balances stay available to its remaining members. If you leave your last group, you can create or join a group from the same session.

For a trial with friends on the same trusted private network, stop the local server and start it with these settings in PowerShell.

```powershell
$env:ROOMTAB_HOST = '0.0.0.0'
python server.py
```

Open splitym using your PC’s private IPv4 address and port `8765`. Friends need to open that same address on their phones. The local firewall and Wi-Fi must allow devices to reach the server. Everyone shares the host’s database, so the host must keep the server running. For access across different networks, this build would need an HTTPS deployment.

## How balances work

- Pay on your own, then create an **Online** or **Cash** expense with the amount, people, reason, date and time. Equal splits are the default. Custom shares must add up to the bill.
- **Review ticket** saves a private draft. You can edit it or come back later. **Approve ticket** posts it to the group and updates the affected pairs’ balances.
- A positive amount means someone owes you. A negative amount means you owe them. Payments made for one another offset automatically.
- Use **Settle up** next to someone you owe on **Overview** or **People**. Submit a settlement ticket with the amount you repaid, date and time. A ticket can record part or all of your current debt.
- Activity shows approved expenses and repayments from the last 45 days. Older entries stay in the ledger and still count toward balances. Your drafts stay available until you approve or discard them.
- **Send reminders** on the **You’re owed** card sends each person a reminder with their balance. Unread reminders pop up when they open the group. The bell shows that group’s notifications.

## Split by Bill

Install the image decoder with `python -m pip install -r requirements.txt`. Create an API key in Google AI Studio and set `GEMINI_API_KEY` in the server's environment, then restart Splitym. The scanner uses `gemini-3.5-flash-lite` through the Gemini Interactions API. Set `SPLITYM_BILL_MODEL` to select another Gemini model with image input and structured output. On Railway, set the key as a sealed variable on the app service. [Google AI Studio API keys](https://aistudio.google.com/apikey) · [Gemini Interactions API](https://aistudio.google.com/docs/interactions-overview)

1. Open **New Expense** and choose **Split by Bill**. Use your camera or upload a JPG, PNG or WebP. The browser camera requires localhost or HTTPS, including when using a phone. A phone visiting the PC's private HTTP address can still upload a photo. [Browser camera requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
2. Check the photo preview and press **Scan Bill**. Review the extracted line prices, quantities, taxes, charges, discounts and payable total. Use **Enter items yourself** to build an itemized split without a scan.
3. Confirm the items and assign each one to a member, share it equally among selected members, or enter how much of it each person had. Use **Review shares** to check the final amounts.
4. Choose who paid, check the title and date, and confirm. The expense posts to the group ledger and uses the same per-member shares and settlement flow as a manual expense.

Splitym removes image metadata and sends the photo to Gemini with interaction storage disabled. Cover personal details, payment identifiers and private addresses before using the Gemini free tier. The server allows scan uploads up to 8 MiB, with hourly limits of 12 scans per account and 120 for the app. Splitym stores the approved expense and member shares. Review and assignment work lives in the current dialog until you save or close it. [Gemini data terms](https://aistudio.google.com/docs/terms)

When Gemini reports a quota limit, Splitym pauses Split by Bill for everyone using the app and shows when it will return. Daily limits reset at midnight Pacific time. For shorter limits Splitym uses Gemini’s retry delay when provided, with a one-minute fallback. Manual Expense and bills already in review remain available. [Gemini rate limits](https://aistudio.google.com/docs/rate-limits)

### Run the tests

```powershell
python -B -m unittest discover -s tests
node --test tests/bill_scan_ui.test.cjs tests/upi_ui.test.cjs
```

The receipt tests exercise exact paise allocation, image normalization, validation, and saving and settling a bill. The test suite substitutes a controlled response at the Gemini boundary. For a live smoke test, configure `GEMINI_API_KEY`, scan a redacted multi-item INR receipt, and compare the extracted rows, GST, and calculated payable to the printed receipt before saving.
