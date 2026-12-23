# Accounts and access

How a person gets a Terroir account, gets back in after a forgotten password, and loses
access. The operator command works on the local stack only and refuses any other target.

## A person forgot their password

1. On `/login` they choose **Forgot your password?** and enter their work email.
2. The page gives the same answer whether or not that email has an account.
3. The email links to `/login/reset`. Opening it changes nothing. **Continue** uses the link,
   which works once, for one hour. See "Where a link opens" below.
4. They choose a new password within 15 minutes. Every session of that account is signed out
   and they sign in again. A refreshed page returns to this step.

If the link has expired or was used, the page offers **Ask for a new link**. Asking for a link,
continuing, saving the password and signing in each have their own limit: five tries a minute
from one network address. When no email was sent, the app log has "A password reset email was not
sent." with Auth's status and code, and no address.

The 15 minutes depend on Auth's access tokens lasting longer than that. `jwt_expiry` is one
hour in `supabase/config.toml`; do not set it below 20 minutes on any project.

## The operator command

Run it from the repository root:

```sh
bash scripts/local/candidate-env.sh node scripts/ops/account.mjs create --email=<address>
bash scripts/local/candidate-env.sh node scripts/ops/account.mjs recovery-link --email=<address>
bash scripts/local/candidate-env.sh node scripts/ops/account.mjs disable --email=<address>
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

The app has no such screen, but a signed-in session can ask Auth directly. Two settings in
`supabase/config.toml` guard that, and a hosted project needs both:

- `require_current_password` makes the request carry the current password. Auth exempts a session
  that began with an emailed link, and an account that has no password yet.
- `secure_password_change` makes a session older than 24 hours prove itself again first.

Both take effect when the stack restarts. This is read from Auth's source, not yet seen on a
running stack.

## Where a link opens

The email and the operator command both build the link from one address: `site_url` in
`supabase/config.toml`, which is `http://127.0.0.1:3140`. So a local link opens only on the
computer that runs the stack, with the app on port 3140. On a phone or another computer it
opens nothing. The private preview on port 3145 (`local-stack.md`) cannot complete a reset yet.
On a hosted project, set `site_url` to the app's real address; links then work on any device.

## Before the reset routes are turned on

Nothing here has run against a real Auth server. With a synthetic account on the local stack,
restarted so that it reads the settings and the template, check and keep the output:

1. Ask for a link, and find it in the mail catcher. An unknown address gets the same page and no email.
2. Open the link twice without **Continue**; it still works. Then continue, try two different
   passwords, and save a matching one. `LINK_REQUIRED` here means Auth's token names another
   sign-in method than `recovery-session.ts` expects.
3. The old password is refused and the new one works. A second browser that was signed in is
   signed out. The used link offers **Ask for a new link**.
4. A new ordinary session that sends Auth `PUT /user` with only a new password is refused.
5. The operator's `create`, `recovery-link` and `disable` each work with `--confirm`.

## The email

`supabase/templates/recovery.html` is the message, and `[auth.email.template.recovery]` in
`supabase/config.toml` names it. Its link must keep pointing at `/login/reset` with
`{{ .TokenHash }}`. Auth's own link (`{{ .ConfirmationURL }}`) is used up by whatever opens it
first, and some mail scanners open links.

The running stack reads the template only when it starts. A change to the settings also needs
a new hash in `scripts/local/candidate-target.mjs`. Local mail goes to the mail catcher at
`http://127.0.0.1:58324`, never to a real inbox.
