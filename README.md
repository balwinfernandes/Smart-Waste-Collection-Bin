# Smart Bin · Web Call Page

Public call page for the **Smart Autonomous Waste Collection Bin** (MDP 2026, VIT Chennai).
Anyone with the link can call the bin to a desk and watch its status live.

Until the hardware is ready, the server **simulates the bin**: it drives the taped loop,
serves calls in route order, waits at each desk, fills up and returns to base. Everyone who
opens the page sees the **same bin and the same queue**.

## Who can do what

| Page | Who | Can |
|---|---|---|
| `/` | Anyone | See status, call a desk, press **Done** at the desk, press **Emergency stop** |
| `/?desk=N` | Anyone at desk N (QR code) | Same, but can only call that one desk |
| `/admin` | Staff (password) | **Resume** after a stop, reset position, liner emptied, calibrate, clear calls, set up desks, print QR codes |

Anyone can stop the bin, because it is a safety control. Only staff can restart it. The server
checks the admin password on every staff action, so hiding the buttons is not the only protection.

## Folder layout

```
public/index.html   the public call page (phone-friendly)
public/admin.html   the staff panel (password)
public/qrcode.min.js  QR code library (qrcodejs 1.0.0, MIT licence)
api/[action].js     one serverless function for every endpoint
lib/bin.js          the bin's state machine and simulation
lib/store.js        where the shared state is saved
vercel.json         tells Vercel to serve public/
```

## Deploy on Vercel

1. Create a new **GitHub** repository (for example `smartbin-call`) and upload all these files,
   keeping the folders as they are.
2. Go to **vercel.com → Add New → Project**, pick the repository and click **Deploy**.
   No framework and no build command are needed.
3. In the project, open **Settings → Environment Variables**, add `ADMIN_PASSWORD` with a strong
   password, then **Deployments → Redeploy**. Without it the admin page stays locked.
4. Open the link Vercel gives you, for example `https://smartbin-call.vercel.app`, and the staff
   panel at `https://smartbin-call.vercel.app/admin`.

### Make the shared bin reliable (recommended, free)

Without a database the bin's state lives in server memory, and Vercel can reset it at any time.
To keep one bin for everyone:

1. In your Vercel project, open **Storage → Create Database → Upstash (Redis)**, free plan.
2. Connect it to the project. Vercel adds the keys (`KV_REST_API_URL`, `KV_REST_API_TOKEN`) for you.
3. Redeploy. `/api/status` now returns `"persistent": true`.

### Settings (Vercel → Settings → Environment Variables)

| Variable | Default | Meaning |
|---|---|---|
| `ADMIN_PASSWORD` | none | Password for `/admin`. Required for any staff action |
| `NUM_DESKS` | `3` | Desks on first start only; after that, set desks in the admin panel |
| `DEVICE_KEY` | none | Secret the real ESP32 must send (only needed once the board exists) |

Redeploy after changing a variable.

## Adding desks

1. Sign in at `/admin` and open **Desks on the route**.
2. Set the number of desks (1 to 16) and give each a name, in the order the bin drives past them
   (Desk 1 is the first marker after the Base). Press **Save desks**.
3. Print the QR cards (**Print QR cards**) and stick each one on its desk.
4. On the floor, tape one marker per desk in the same order. Once the board is connected, its
   firmware desk count must match.

## API

| Method | Path | Does |
|---|---|---|
| GET | `/api/status` | State, position, queue, fill, battery, `mode` (`sim` or `device`) |
| POST | `/api/call?desk=N` | Queue a desk (route order; repeats ignored) |
| POST | `/api/done` | Send the bin on from a desk |
| POST | `/api/estop` | Emergency stop (anyone) |
| POST | `/api/admin?op=…` | Staff only, header `x-admin-key: <ADMIN_PASSWORD>`. `op` is one of `check`, `stop`, `resume`, `reset`, `emptied`, `calibrate`, `clear`, `desks` (body `{"names":["Reception","Lab 1"]}`) |

## When the board arrives

The ESP32 joins a Wi-Fi network with internet (a phone hotspot works; campus Wi-Fi may block it)
and every second sends:

```
POST /api/device
header  x-device-key: <DEVICE_KEY>
body    {"state":"DRIVING","position":1,"target":2,"fill":40,"fillValid":true,
         "batteryV":7.6,"distanceCm":null,"isFull":false,"served":[2]}
```

The reply is `{"called":[3],"commands":["done"]}`: the desks waiting and any button presses
from the page. While the board keeps reporting, the simulation switches off and the page shows
**Connected to bin**. If the board goes quiet for 10 s, the simulation takes over again.

## Test locally (optional)

Install the Vercel CLI (`npm i -g vercel`), then run `vercel dev` in this folder and open
`http://localhost:3000`.
