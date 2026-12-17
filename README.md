# Movement check-in portal

This is the first live version of the client portal. It only covers check-ins:

- **Members** sign in and see two tabs: **My check-in**, a daily form, and **My progress**, with their own charts and entries. They never see anyone else's data.
- **Coaches** see every member: the check-in tracker (Red, Amber or Green), each member's progress and flags, private coach notes, and a pre-written WhatsApp message.
- **Admins** see everything coaches see. They also get a **Team** tab where they can make someone a coach or an admin. Sales, payments and KPIs from the prototype can be added here later.

## How it works

| Part | What it does | Cost |
|---|---|---|
| **Supabase** | Database, sign-in emails, and the rules that decide who can see what | Free tier is plenty for a small gym |
| **GitHub Pages** | Hosts the web page | Free |

Members sign in with a one-tap email link, so there are no passwords to manage. The access rules live in the database itself, not only in the page. Even someone who knows how to edit web pages cannot read another member's data.

---

## Setup (about 45 minutes, one time)

### 1. Create the Supabase project
1. Go to supabase.com and sign up. You can sign in with GitHub.
2. Click **New project**. Name it `movement-portal`, choose a strong database password and save it in your password manager. Pick the **London (eu-west-2)** region so data stays in the UK.
3. Wait a couple of minutes while the project starts.

### 2. Create the database
1. In the left menu, open **SQL Editor**, then click **New query**.
2. Open `supabase/schema.sql` from this folder, copy all of it, paste it in, and click **Run**.
3. You should see "Success. No rows returned".

### 3. Lock down sign-in
In **Authentication**:
1. Under **Sign In / Providers**, keep **Email** turned on and turn **Allow new users to sign up** off. People can then only get in if you invite them.
2. Leave **URL Configuration** for now. You come back to it in step 5.

### 4. Put the code on GitHub
1. On GitHub, create a new repository, such as `movement-portal`. Private is fine on a paid GitHub plan. On a free plan, GitHub Pages needs the repository to be **public**. The code holds no secrets, so that is safe.
2. Click **Add file**, then **Upload files**. Drag in everything from this folder: `index.html`, `app.js`, `db.js`, `config.js`, `styles.css`, `README.md`, and the `supabase` folder. Then click **Commit changes**.
3. In Supabase, go to **Project Settings**, then **API** (on newer projects, **API Keys**). Copy the **Project URL** and the **publishable** key. On older projects it is called the **anon public** key.
4. On GitHub, open `config.js`, click the pencil icon, paste the two values in place of the placeholders, and commit.
   - Only ever use the publishable or anon key. **Never** paste the `secret` or `service_role` key anywhere in this code.

### 5. Turn on the website
1. In the GitHub repository, go to **Settings**, then **Pages**.
2. Under **Source**, choose **Deploy from a branch**. Pick the branch `main` and the folder `/ (root)`, then click **Save**.
3. After a minute or two, your address appears, for example `https://your-username.github.io/movement-portal/`.
4. Back in Supabase, open **Authentication**, then **URL Configuration**:
   - Set **Site URL** to that exact address, including the slash at the end.
   - Add the same address under **Redirect URLs**.

### 6. Make yourself the admin
1. In Supabase, go to **Authentication**, then **Users**, then **Invite user**, and enter your own email.
2. In the **SQL Editor**, run this with your own email and name filled in:
   ```sql
   update public.profiles
   set role = 'admin', full_name = 'Your Name'
   where email = 'you@example.com';
   ```
3. Open the invite email, click the link, and you land in the portal as admin.

### 7. Add coaches and members
- **Coaches:** invite them as in step 6.1. Then open the portal's **Team** tab and change their role to **Coach**.
- **Members:** invite them the same way. They show up in the **Members** tab, where you fill in their name, phone number, accountability level, coach, goal and targets.
- **Leavers:** untick **Active** in Members. That hides them from the tracker and keeps their history. To delete someone completely, delete them in **Authentication**, then **Users**.

### 8. Test before you go live
1. Invite a second email address of your own as a test member.
2. Sign in as that member, ideally in a private browser window, and submit a check-in.
3. Check that the test member sees only their own data.
4. As the admin, check the entry appears in **Check-ins** and **Progress** straight away.

---

## Switching on "Onboard new member"

The **Onboard new member** button on the Members page uses a small secure function that runs in Supabase. You set it up once:

1. Open `supabase/functions/invite-member/index.ts` on GitHub and click **Copy raw file**.
2. In Supabase, open **Edge Functions**, then **Deploy a new function**, then **Via Editor**.
3. Name it exactly `invite-member`, delete the sample code, paste, and click **Deploy function**.

Coaches and admins can then add members from the portal. Members can't use it.

## Before you invite lots of members

- **Sign-in emails:** Supabase's built-in email sender is only for testing. It sends just a few emails an hour, so set up your own sender before going live. Create a free account with an email service such as Resend or Brevo, then enter its details in Supabase under **Project Settings**, **Authentication**, **SMTP Settings**. You can also change the wording of the emails under **Authentication**, **Emails**.
- **Privacy:** weight, body fat and food data count as health information under UK GDPR. Before collecting it, tell members what you collect, why, and who can see it, for example in a short privacy notice linked from your website. Keep track of who has coach or admin access.
- **Your own web address (optional):** to use an address like `portal.movementlifestylefitness.com`, add it in GitHub under **Settings**, **Pages**, **Custom domain**. Then add a CNAME record wherever your domain is managed, such as Squarespace domains. After that, update the Site URL and Redirect URLs in Supabase to the new address.

## Making changes later

Edit a file on GitHub, commit, and the site updates within a minute or two.

To try changes on your own computer first, open this folder in a terminal, run `python3 -m http.server 8000`, and visit `http://localhost:8000`. Opening `index.html` by double-clicking it will not work. To sign in locally, add `http://localhost:8000/` to the Redirect URLs in Supabase.

## What's in the folder

| File | Purpose |
|---|---|
| `index.html` | The page shell and logo |
| `styles.css` | Look and feel, the same as the prototype |
| `app.js` | Everything the portal does: sign-in, forms, tracker, flags, charts |
| `db.js` | Connects to Supabase |
| `config.js` | Your Supabase address and public key. **The only file you must edit** |
| `supabase/schema.sql` | Database tables and the access rules for members, coaches and admins |
