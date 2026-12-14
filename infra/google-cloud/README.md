# Set up Google Cloud for Arvid

This folder holds a Terraform script and a runbook. An IT person runs them once. Afterwards the company's Google Cloud is ready for Arvid, for the people in one Google group: transcripts, summaries and image descriptions run on Vertex AI in the EU, and the meeting is named from the person's calendar. Nothing passes through anyone else's servers.

Example: IT runs the script and adds five people to the group `arvid-users@example.com`. Those five can use Gemini in the company's project; everyone else in the company cannot. Open Arvid uses the project once the person has signed in and the settings are in place (section 5).

## What the script does

- Creates a new project, `<company>-arvid`, in your organization, and links your billing account to it.
- Turns on APIs in it: Vertex AI (`aiplatform.googleapis.com`) and Google Calendar (`calendar-json.googleapis.com`), plus Cloud Identity (`cloudidentity.googleapis.com`) when it makes the group, Cloud Billing Budget (`billingbudgets.googleapis.com`) with a budget, and Cloud Logging (`logging.googleapis.com`) with the access log, so the log can be read.
- Creates the Google group (or uses one you already have).
- Gives the group the role Vertex AI User (`roles/aiplatform.user`). The role covers all of Vertex AI in this project, not only calls from Arvid: someone in the group could also use Gemini there with other tools. Google has no role for "only from Arvid", so keep the group to the people you trust with that.
- Optionally sets a monthly budget with email alerts (`budget_amount`), and turns on the Vertex AI access log (`vertex_access_log`). See "Usage and cost".
- Prints the `ai.json` content that Arvid needs.

The region is the EU multi-region `eu`. No other region is accepted.

## Before you start

You need:

- **Google Cloud rights.** Project Creator on the organization or folder, and Billing Account User on the billing account. When the script looks up your organization (`create_group = true`, or without `org_id`/`folder_id`): also Organization Viewer (`roles/resourcemanager.organizationViewer`) on the organization.
- **For a budget** (`budget_amount`): the permission `billing.budgets.create` on the billing account, which Billing Account Administrator and Billing Account Costs Manager have. Billing Account User is not enough. Your login also needs permission to use the project (`serviceusage.services.use`, which Owner has), because the request is billed to it.
- **Google Workspace admin rights**, to set the session rule (section 4). To let the script create the group you also need the Groups Admin role (or super admin).
- **Billing account id:** the plan refuses a missing id, or one not written like `0X0X0X-0X0X0X-0X0X0X`.
- **Tools:** [Terraform](https://developer.hashicorp.com/terraform/install) 1.5 or newer, and the [gcloud CLI](https://cloud.google.com/sdk/docs/install).

If a Google call says a quota project is missing, run `gcloud auth application-default set-quota-project <an-existing-project-of-yours>`. The new project does not exist before the apply.

**Cost.** You pay per use. Switched-on APIs cost nothing while nobody uses them. Calls to Vertex AI are billed to your project at Google's rates: see [Vertex AI pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing). The script creates nothing that bills by the hour.

## 1. The group

By default the script creates the group for you, so there is nothing to do in this step. You only give your Workspace domain (`org_domain`) in section 2; the address is built from it (see "The names"). The script does not manage members: add and remove people in the Workspace admin console (admin.google.com, then Directory, then Groups).

If you already have a group, set `create_group = false` and give its address as `group_email`. Or make one by hand in the admin console: Directory, Groups, Create group, for example `arvid-users@example.com`.

## 2. Run the script

Log in so Terraform can use your Google account:

```
gcloud auth application-default login
```

Copy the example settings and edit them:

```
cd infra/google-cloud
cp terraform.tfvars.example terraform.tfvars
```

`terraform.tfvars` needs three lines:

```
company         = "acme"
org_domain      = "example.com"
billing_account = "0X0X0X-0X0X0X-0X0X0X"
```

The script puts the new project in your organization, found from `org_domain`. To use a folder instead, set `folder_id`. Set `org_id` to skip the lookup of the project's organization (the lookup still runs for the group's customer id when `create_group = true`).

With an existing group, add `create_group = false` and `group_email = "arvid-users@example.com"`.

The script creates the project in your Google Workspace (or Cloud Identity) organization, so a personal gmail.com account cannot be used.

### The names

You give no names. The script builds them from `company` and `org_domain`:

| What | Name | Example |
|---|---|---|
| Project | `<company>-arvid` | `acme-arvid` |
| Group | `arvid-users@<org_domain>` | `arvid-users@example.com` |
| Group name | Arvid users | |

The group is inside your own domain, so its name cannot collide with anyone else's. Project ids are unique across all of Google, so the project id needs your company name in front. If `acme-arvid` is taken, set `project_id`, for example `acme-arvid-eu`. Override the group with `group_email` and `group_display_name`.

The script looks up your Workspace customer id from `org_domain`, so you do not need to find it. It also turns on the Cloud Identity API in your project, and bills the group request to that project: Google refuses group requests from user logins otherwise. Your login needs permission to use the project (`serviceusage.services.use`, which Owner has).

Then run:

```
terraform init
terraform plan
terraform apply
```

Do not change `company`, `project_id`, `org_domain`, `create_group` or `group_email` after the first apply. A new `group_email` deletes the group, with its members, and makes a new empty one; `create_group = false` deletes it. Changing `company` or `project_id` deletes the project and creates a new one. To stop the script managing the group, run `terraform state rm 'google_cloud_identity_group.arvid[0]'` first.

Read the plan before you apply. Type `yes` to apply.

`terraform.tfvars` and the state files (`terraform.tfstate`) are not committed. Keep the state file: `destroy` needs it.

At the end Terraform prints `ai_json` and `next_steps`. Section 5 writes `ai_json` to the file Arvid reads.

## 3. Console steps the script cannot do

Google shut down the API behind Terraform's `google_iap_brand` and `google_iap_client` on 2026-03-19. So these steps are clicks. In the Google Cloud console, open your project, then Google Auth Platform.

In a new project Google shows "Google Auth Platform not configured yet" and a **Get started** button. Click it. The wizard has four pages:

1. **App information.** App name: **Arvid**. User support email: an address of yours.
2. **Audience.** Choose **Internal**. Only accounts in your organization can then sign in or connect.
3. **Contact information.** An email address.
4. **Finish.** Agree to the Google API Services User Data Policy, then **Create**.

Then:

5. **Data Access.** In the left menu open Data Access, then **Add or remove scopes**. Add these five:
   - `openid`
   - `email`
   - `profile`
   - `https://www.googleapis.com/auth/calendar.readonly`
   - `https://www.googleapis.com/auth/cloud-platform`

   A scope that is not in the list goes in **Manually add scopes**, then **Add to table**. Then **Update** and **Save**.
6. **Clients.** In the left menu open Clients, then **Create client**. Application type: **Desktop app**. Name: **Arvid**. **Create**. In the dialog click **Download JSON** right away; Google may show the secret only once.

If Google Auth Platform is already configured, skip the wizard and do not change its audience; only add the missing scopes. If the project already has an "Arvid" client, use it. Do not make a second client.

**Make the client file.** Arvid reads a file named `oauth-clients.json`. It is JSON, with the client under the key `google`:

```
{
  "google": {
    "clientId": "123456789012-abc.apps.googleusercontent.com",
    "clientSecret": "xxxxxxxx"
  }
}
```

Take `clientId` from `client_id` and `clientSecret` from `client_secret` in the file you downloaded. This command writes the file for you and prints nothing:

```
jq '{google: {clientId: .installed.client_id, clientSecret: .installed.client_secret}}' \
  ~/Downloads/client_secret_*.json \
  > oauth-clients.json
```

It needs `jq`. Only one `client_secret_*.json` may be in Downloads; otherwise write the file's full name instead of the `*`. If Arvid then refuses the file, it is empty or holds two clients: run the command again with the full file name.

Section 5 gives this file to Arvid. For a Desktop app the secret is not really secret, but do not post it publicly. A client in this file wins over any client built into the app.

## 4. The re-login rule

Optional. In the Workspace admin console: Security, then Access and data control, then Google Cloud session control. You set how often people must sign in again for Google Cloud.

In open Arvid, signing in (Settings, Account) is also what connects Google Cloud: one login, one consent page that names both. The sign-in accepts only your Workspace domain: `ai.json` carries it (`signIn.domain`, the same as `org_domain`, or the domain of `group_email` when `org_domain` is not given). Give `org_domain` when the group is on a different domain than the people's accounts: Google's `hd` is the account's Workspace domain, and the pin would refuse every sign-in.

What the rule ends: that login. Arvid then shows "Needs signing in again" on the Account row, and the person is signed out of Arvid until they sign in again; without Google Cloud there is no AI anyway. Their calendar connection is its own grant and keeps working. A recording in progress is meant to keep recording.

## 5. Give Arvid its settings

Write the `ai_json` output to a file named `ai.json`. Run this in `infra/google-cloud`:

```
terraform output -raw ai_json > ai.json
```

Send `ai.json` and `oauth-clients.json` to the people who use Arvid. Each person opens Arvid, then Settings, then Account, and clicks **Import setup files…**. They pick both files in one go. Arvid shows where meetings will be processed and asks before saving. They click **Continue**. Settings, Account always shows where meetings go.

An `ai.json` made before the file had the sign-in domain is refused: Arvid says it has no sign-in domain. Make it again with the command above and import it again.

The file looks like this:

```
{ "vendor": "google", "google": { "project": "my-project", "location": "eu" }, "signIn": { "provider": "google", "domain": "example.com" } }
```

Manual fallback: put both files, named `ai.json` and `oauth-clients.json`, in Arvid's app-data folder. On a Mac that is `~/Library/Application Support/com.meenorah.arvid.open/`, and on Windows `%APPDATA%\com.meenorah.arvid.open\`. Restart Arvid after you change them.

Run the `terraform output` command again at any time; without the `> …` part it only prints the content. Keep `-raw`: without it Terraform prints the JSON as a quoted, escaped string, and Arvid cannot read that.

Then, in open Arvid's Settings, click "Sign in with Google" under Account and allow everything on the consent page, Google Cloud included. The calendar is a separate button.

## 6. Test it

Check the setup without the app. Sign in as someone in the group, then ask Vertex AI for one short answer (replace `my-project`):

```
gcloud auth login
curl -s -X POST \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "Content-Type: application/json" \
  "https://aiplatform.eu.rep.googleapis.com/v1/projects/my-project/locations/eu/publishers/google/models/gemini-3.5-flash:generateContent" \
  -d '{"contents":[{"role":"user","parts":[{"text":"Say OK."}]}]}'
```

You should get a JSON answer that contains "OK". An answer with `403` and "permission" means the person is not in the group yet (a new member can take a few minutes). `403` and "API has not been used" means the API is still switching on. `403` and "Billing must be enabled" means the project has no billing linked.

Then test the app: sign in under Account in Settings, start a short meeting, and look for the transcript and summary in the meeting folder.

## Adding and removing people

Use the group. Add or remove the person in the Workspace admin console. No script run is needed. Removal can take a few minutes to reach Vertex AI.

## Usage and cost

Three ways to see what Arvid costs and who uses it. All of them come from Google's own tools.

**Money per day and per service.** In the Cloud console open Billing, then Reports, and filter by your project. It needs no setup.

**Email alerts.** Set `budget_amount` in `terraform.tfvars`, for example `budget_amount = 200`. The script makes one budget for this project only, per calendar month, in whole units of the billing account's currency. Google emails when the month's spend passes 50%, 90% and 100% of it. The emails go to Google's default recipients: the Billing Account Administrators and Billing Account Users of the billing account. A budget only sends emails; it never stops anything. To send them to other addresses, open the budget in the console (Billing, Budgets & alerts) and link a Monitoring email channel there; the script does not manage that, and a later `terraform apply` may undo changes made to the budget in the console. Without `budget_amount` there is no budget.

**Who used it.** `vertex_access_log` (on by default; set it to `false` to skip) turns on Data Access audit logs for Vertex AI (reads and writes). Each call then leaves a log entry with the person's email. In the console open Logging, then Logs Explorer, and run:

```
protoPayload.serviceName="aiplatform.googleapis.com"
```

The person is in the field `protoPayload.authenticationInfo.principalEmail`; add it as a column. The same query from a terminal (replace `my-project`; `--freshness=7d` looks back seven days, the default is one day):

```
gcloud logging read 'protoPayload.serviceName="aiplatform.googleapis.com"' \
  --project=my-project --freshness=7d --limit=20 \
  --format='table(timestamp,protoPayload.methodName,protoPayload.authenticationInfo.principalEmail,protoPayload.status.code)'
```

What you see:

- **Live transcription.** Method `google.cloud.aiplatform.v1beta1.LlmBidiService.BidiGenerateContent`, with a resource name that ends in the live model, `gemini-3.5-transcribe-live`. Each live session is one operation, logged as two entries: the first with the setup, the second with the audio. The session's status is `10` ("The operation was aborted.") whenever the app closes the session itself: at Stop, at the routine handover to a new session, or at a restart. That is normal, not an error. When a meeting is recorded as two sides (your microphone and the others' audio), each side has its own sessions.
- **Summaries and photo descriptions.** Method `google.cloud.aiplatform.v1.PredictionService.GenerateContent`, model `gemini-3.5-flash`.

Reading the access log needs the Cloud Logging API. The script switches it on. In a project made by an earlier version of the script, run `terraform apply` again, or switch it on once by hand: `gcloud services enable logging.googleapis.com --project=my-project`.

**Cost of the logs.** Google leaves Data Access logs off by default because they can be large, and Google says that turning them on might add to your project's log usage charges. Cloud Logging has a free monthly allowance that these logs count toward; see Google's Cloud Logging pricing page for the current numbers. Check the logs' size in Logging after the first week.

## If it fails

**"Caller does not have required permission to use project <id>"** (`USER_PROJECT_DENIED`). You may see it on the group or budget step right after the script created the project. Google takes a few minutes to apply the new project's owner rights. Wait a few minutes, then run `terraform plan` and `terraform apply` again. The parts already created are kept.

**"Permission denied for group resource '<group>'"** (`Error(2015)`). The person running the script is not allowed to create Google groups. Ask the Workspace admin for the Groups Admin role (Admin console, Account, Admin roles, Groups Admin, Assign users). Or have the admin create the group, and set `create_group = false` with that group's `group_email`.

## Switching off

```
terraform destroy
```

- Deletes the project, and the group if the script created it (run `terraform state rm 'google_cloud_identity_group.arvid[0]'` first to keep the group). Google keeps a deleted project for 30 days, and you can restore it in that time. Its id can never be used again: to start over, set a new `project_id`.
- **Budget and access log:** `destroy` deletes the budget (no more emails) and removes the Vertex AI audit config. The access log goes with the project; the budget is on the billing account, so `terraform destroy` deletes it.

The OAuth client and the Google Auth Platform setup were made by hand, but they live inside the project, so deleting the project removes them too.
