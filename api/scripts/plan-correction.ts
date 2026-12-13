/**
 * One-off: tells Pro and Super readers the real AI allowance, because the
 * welcome push that landed seconds after they paid said "1,000 AI answers a
 * month" (Pro) and "Unlimited" (Super) between 2026-09-26 and the fix.
 * Pro gets 500 a month and Super 5,000.
 *
 *   npm run plan-correction                      # dry run: who would be told
 *   npm run plan-correction -- --send            # send to everyone on a paid plan
 *   npm run plan-correction -- --paying --send   # only readers who actually paid
 *
 * Only readers now on a paid plan with a phone signed in are told: a push is
 * the channel the wrong number arrived on, so it's the channel that corrects
 * it. --paying leaves out plans an admin granted (testers, and your own
 * accounts), who were told the same wrong number but paid nothing for it.
 * Run it once — nothing here records that it ran.
 */
import { loadConfig } from '../src/config.js';
import { connectMongo, disconnectMongo } from '../src/db/connect.js';
import { firebaseApp, parseServiceAccount } from '../src/auth/firebase-app.js';
import { disabledPusher, fcmPusher } from '../src/push/pusher.js';
import { notifyUser, type Localized } from '../src/push/notify.js';
import { mongoAccountStore } from '../src/services/mongo-accounts.js';
import { UserModel } from '../src/db/models/account.js';
import { allowanceFor, limitsFrom } from '../src/services/quota.js';
import type { Tier } from '../src/services/accounts.js';

const send = process.argv.includes('--send');
const payingOnly = process.argv.includes('--paying');
const config = loadConfig();
const limits = limitsFrom(config);

/** The correction, naming the number this plan really gives. */
const correction = (tier: Tier): Localized => {
  const a = allowanceFor(tier, limits);
  const n = a.period === 'month' ? a.max.toLocaleString('en-IN') : null;
  if (n === null) return () => ({ title: '', body: '' });
  const name = tier === 'pro' ? 'Pro' : 'Super';
  return (lang) =>
    lang === 'hi'
      ? {
          title: 'आपके प्लान के बारे में एक सुधार',
          body: `${name} लेने पर हमारे संदेश में गलत संख्या चली गई थी। ${name} में हर महीने ${n} AI जवाब मिलते हैं — आपके खाते में यही हैं। गलती के लिए माफ़ी।`,
          route: '/plans',
          tag: 'plan',
        }
      : {
          title: 'A correction about your plan',
          body: `Our welcome message gave the wrong number when you got ${name}. ${name} includes ${n} AI answers a month — that's what your account has. Sorry for the mix-up.`,
          route: '/plans',
          tag: 'plan',
        };
};

const account = parseServiceAccount(config.FIREBASE_SERVICE_ACCOUNT);
if (send && (!config.FIREBASE_PROJECT_ID || !account)) {
  console.error('FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT are needed to send notifications');
  process.exit(2);
}
const pusher = send && account && config.FIREBASE_PROJECT_ID ? fcmPusher(firebaseApp(config.FIREBASE_PROJECT_ID, account)) : disabledPusher;

await connectMongo(config.MONGODB_URI);
try {
  let sent = 0;
  for (const tier of ['pro', 'super'] as const) {
    const withDevices = await mongoAccountStore.usersWithDevices(tier);
    // Who paid for this plan, as opposed to being granted it. Named plans,
    // not `$ne: 'free'`: that also matches the accounts old enough to have no
    // storeTier field, and counted them as subscribers.
    const paid = new Set(
      (await UserModel.find({ _id: { $in: withDevices }, storeTier: { $in: ['pro', 'super'] } }, { _id: 1 }).lean()).map((d) => d._id as string),
    );
    const uids = payingOnly ? withDevices.filter((u) => paid.has(u)) : withDevices;
    console.log(`${tier}: ${withDevices.length} reader(s) with a phone signed in — ${paid.size} paid, ${withDevices.length - paid.size} granted`);
    console.log(`  telling ${uids.length}${payingOnly ? ' (--paying)' : ''}`);
    console.log(`  en: ${correction(tier)('en').body}`);
    console.log(`  hi: ${correction(tier)('hi').body}`);
    if (!send) continue;
    for (const uid of uids) sent += await notifyUser(mongoAccountStore, pusher, uid, correction(tier));
  }
  console.log(send ? `sent to ${sent} device(s)` : 'dry run — nothing sent; add --send');
} finally {
  await disconnectMongo();
}
