# Accounts and access

How a person gets a Terroir account, gets back in after a forgotten password, and loses
access. The operator command works on the local stack only and refuses any other target.

## A person forgot their password

1. On `/login` they choose **Forgot your password?** and enter their work email.
2. The page gives the same answer whether or not that email has an account.
3. The email links to `/login/reset`. Opening it changes nothing. **Continue** uses the link,
   which works once, for one hour. See "Where a link opens" below.
4. They choose a new password within 5 minutes. Every session of that account is signed out
   and they sign in again. A refreshed page returns to this step.

If the link has expired or was used, the page offers **Ask for a new link**. Asking for a link,
continuing, saving the password and signing in each have their own limit: five tries a minute
from one network address. When no email was sent, the app log has "A password reset email was not
sent." with Auth's status and code, and no address.

The link's token is in the part of the address after `#`, which a browser never sends to a
server, and the page removes it from the address as soon as it opens. The page keeps the token
only while it is open: it forgets it when the person leaves, chooses **Back to sign in**, or has
not pressed **Continue** within 5 minutes. The link in the email still works after that.

### When someone leaves a reset open

**Continue** opens a session at Auth for this one purpose. Its token is only in a cookie that
scripts cannot read, and nothing in the browser can renew it. These end it and remove the cookie:

- **Back to sign in** on the page
- anyone's successful sign-in or sign-out in the same browser, just after it has succeeded
- saving the new password

If nobody does any of these, the page takes the form away after 5 minutes and the cookie runs
out, but the session at Auth is not ended. The app itself refuses the token 6 minutes after
**Continue**, which allows a minute for clocks that differ.

When Auth does not end the session within 5 seconds, the cookie is still removed. The page then
says that it could not confirm the end; after a sign-in or sign-out the app log has "A password
reset left open on this device was not ended." No browser holds the token any more. A copy of it
would still work in the app for those 6 minutes, and at Auth itself until it expires: one hour
after **Continue** with `jwt_expiry` as in `supabase/config.toml`. The same is true when the time
ran out or the browser was closed.

Do not set `jwt_expiry` below 10 minutes on any project, or a reset has less than its 5 minutes.

## The operator command

Run it from the repository root:

```sh
pnpm ops:account create --email=<address>
pnpm ops:account recovery-link --email=<address>
pnpm ops:account disable --email=<address>
```

Each one reads, says what it would do and changes nothing. Add `--confirm` to do it. The
command takes the stack lock and makes the ownership and migration checks that a live suite
makes, so it also refuses while another command holds the stack.

| Action | What it does |
|---|---|
| `create` | Makes a confirmed account with no password, then writes a one-time link to choose one. Refuses an address that already has an account, disabled or not. |
| `recovery-link` | Writes a one-time link to set a new password. An earlier link stops working. Refuses a disabled account. |
| `disable` | Blocks sign-in. The account and its records stay. |

No password is ever made or shown. The link goes to a new file under
`$HOME/.cache/terroir-rebuild/account-links/` that only the current user can read. The
command refuses a folder that others can open, before it changes anything. It prints the file's path, never the link.
Give the link to that person only, then delete the file.

### After `create`

The account opens no restaurant until an owner gives it access on the **Team** page. The
database also gives every new account a restaurant of its own in the older tables, as it does
for any sign-up. The pilot screens do not use it.

### After `disable`

A screen that is already open can keep working until its session token runs out, up to one
hour. To stop it at once, also remove the person's access on the **Team** page. This command
has no action to enable an account again.

## Changing a password without a link

A signed-in person changes it on `/pilot/account`, which asks for the current one. A signed-in
session can also ask Auth directly, without the app. Two settings in `supabase/config.toml`
guard that, and a hosted project needs both:

- `require_current_password` makes the request carry the current password. Auth exempts a session
  that began with an emailed link, and an account that has no password yet.
- `secure_password_change` makes a session older than 24 hours prove itself again first.

Both take effect when the stack restarts. See "After the stack restarts" below.

## Where a link opens

The email and the operator command both build the link from one address: `site_url` in
`supabase/config.toml`, which is `http://127.0.0.1:3140`. So a local link opens only on the
computer that runs the stack, with the app on port 3140. On a phone or another computer it
opens nothing. The private preview on port 3145 (`local-stack.md`) cannot complete a reset yet.
On a hosted project, set `site_url` to the app's real address; links then work on any device.

## After the stack restarts

The reset has run against the local stack's own Auth server and mail catcher, but on a stack
that was started before this file's settings and email existed. That stack requires neither the
current password nor a recent sign-in, takes passwords of six characters, and sends Auth's
standard email, whose link does not open the app. The app itself asks for eight characters.

Nothing refuses to work on such a stack: the checks compare the settings file with its pinned
hash, not with the running containers. But until it restarts, a person who asks for a link gets
one that does not lead to `/login/reset`; use `pnpm ops:account recovery-link` for them.

After the next restart, check these with a synthetic account:

1. The email is the one in "The email" below, and its link opens `/login/reset`.
2. A reset still saves without the current password.
3. An ordinary session that sends Auth `PUT /user` with only a new password is refused.
4. The reset page shows its own message for a password that Auth finds too weak.

## Before a hosted project uses this

**The caller's address.** Set `TERROIR_CLIENT_ADDRESS_HEADER` to the one header that the public
edge overwrites with the caller's address: `x-real-ip` on Railway. The five tries a minute are
counted by that address. While it is empty, or names a header the app does not know, everyone
shares one allowance for each step, so five requests a minute stop password resets for every
restaurant. No other header is ever read, so a caller cannot get a new allowance by sending one.
`rebuild-release.md`, "Sign-in settings on a hosted project", has the check to run after deployment.

**Supabase's own limits.** The app calls Auth from one server, so Auth sees one address for
everybody. As documented by Supabase in December 2026:

| Limit | Default | Counted for |
|---|---|---|
| Emails that Auth sends | 2 an hour with the built-in mail service | the whole project |
| `/recover`, which asks for the email | 30 in 5 minutes | this server's address |
| `/verify`, which **Continue** calls | 30 in 5 minutes | this server's address |
| `PUT /user`, which **Save password** calls | 30 in 5 minutes | this server's address |
| A second email to the same person | 60 seconds after the first | that person |

Two emails an hour is too few to run on: set up custom SMTP, then raise the email limit. When a
limit is reached, a request for a link still gets its usual answer and the app log says that no
email was sent. **Continue** and **Save password** ask the person to wait a minute.

## Known limits

- The new email has not been opened from a real mail app. Some may change a link, and one that
  drops the part after `#` leaves the person at "Open the link in your email".
- The browser's own history keeps the address a link was opened with, token included (seen in
  Chromium). The page cannot remove that. Until the link is used, replaced or an hour old, someone
  who looks there on a shared device can open it. Open reset links on your own device, or finish.
- A copied token of an open reset keeps working for the times above. Nothing calls it back.
- There is no limit for one email address across many network addresses. Someone who controls
  many can keep asking for links for one person. Each new link ends the earlier one, so that
  person may find only the newest link works, and the project's email allowance is used up. They
  can still sign in with their password, and `recovery-link` still works.
- The limiter remembers 50,000 network addresses for each step. During a flood from more than
  that, new addresses share one allowance and resets slow down for everyone. Sign-in keeps its own.
- Auth can accept one link twice when **Continue** is pressed twice in the same instant. Both
  are the holder of the same link, and the first saved password ends both.
- Auth sends one person at most one email in a set time (`max_frequency`). A second request
  inside it gets the same answer on the page and no email; the app log has the line above.

## The email

`supabase/templates/recovery.html` is the message, and `[auth.email.template.recovery]` in
`supabase/config.toml` names it. Its link must keep pointing at `/login/reset` with
`{{ .TokenHash }}` after a `#`, not a `?`, so no server or log receives the token. A link from
before that change still works: the page takes its token out of the address too. Auth's own link (`{{ .ConfirmationURL }}`) is used up by whatever opens it
first, and some mail scanners open links.

The running stack reads the template only when it starts. A change to the settings also needs
a new hash in `scripts/local/candidate-target.mjs`. Local mail goes to the mail catcher at
`http://127.0.0.1:58324`, never to a real inbox.
