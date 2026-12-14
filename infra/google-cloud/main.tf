locals {
  # Names are built from the company and the domain unless given.
  project_name = var.project_id != null ? var.project_id : (var.company != null ? "${var.company}-arvid" : null)
  group_email  = var.group_email != null ? var.group_email : (var.org_domain != null ? "arvid-users@${var.org_domain}" : null)

  # The Workspace domain people sign in with: org_domain, else the group's domain.
  sign_in_domain = var.org_domain != null ? var.org_domain : (local.group_email != null ? lower(element(split("@", local.group_email), 1)) : null)

  # The organization is looked up from org_domain when it is needed.
  need_org = var.create_group || (var.org_id == null && var.folder_id == null)
  org_id   = var.org_id != null ? var.org_id : (var.folder_id == null ? data.google_organization.this[0].org_id : null)
}

data "google_organization" "this" {
  count  = local.need_org ? 1 : 0
  domain = var.org_domain

  lifecycle {
    precondition {
      condition     = var.org_domain != null
      error_message = "Give org_domain (your Workspace domain). It is used to find your organization."
    }
  }
}

# The project is always created.
resource "google_project" "new" {
  name            = local.project_name
  project_id      = local.project_name
  org_id          = local.org_id
  folder_id       = var.folder_id
  billing_account = var.billing_account
  deletion_policy = "DELETE"

  lifecycle {
    precondition {
      condition     = local.project_name != null
      error_message = "Give company (the project becomes <company>-arvid) or project_id."
    }
    precondition {
      condition     = var.org_id == null || var.folder_id == null
      error_message = "Set org_id or folder_id, not both."
    }
  }
}

locals {
  project_id     = google_project.new.project_id
  project_number = google_project.new.number
  want_budget    = var.budget_amount != null
}

# Switch on the APIs. A destroy never switches an API off.
resource "google_project_service" "api" {
  for_each = toset(concat(
    ["aiplatform.googleapis.com", "calendar-json.googleapis.com"],
    var.create_group ? ["cloudidentity.googleapis.com"] : [],
    local.want_budget ? ["billingbudgets.googleapis.com"] : [],
    # The Data Access logs are written without it, but reading them (Logs
    # Explorer, gcloud logging read) needs the Logging API, which a new
    # project does not have on.
    var.vertex_access_log ? ["logging.googleapis.com"] : [],
  ))

  project                    = local.project_id
  service                    = each.key
  disable_on_destroy         = false
  disable_dependent_services = false
}

# The group, when the script creates it. People are NOT managed here: add and
# remove them in the Workspace admin console.
resource "google_cloud_identity_group" "arvid" {
  count    = var.create_group ? 1 : 0
  provider = google.billed

  parent       = "customers/${data.google_organization.this[0].directory_customer_id}"
  display_name = var.group_display_name

  group_key {
    id = local.group_email
  }

  labels = {
    "cloudidentity.googleapis.com/groups.discussion_forum" = ""
  }

  initial_group_config = "EMPTY"

  depends_on = [google_project_service.api]

  lifecycle {
    precondition {
      condition     = local.group_email != null
      error_message = "Give group_email or org_domain (the group becomes arvid-users@<org_domain>)."
    }
  }
}

# Add the group. Additive only: nobody else's access changes.
resource "google_project_iam_member" "group_vertex_user" {
  project = local.project_id
  role    = "roles/aiplatform.user"
  member  = "group:${local.group_email}"

  depends_on = [google_project_service.api, google_cloud_identity_group.arvid]

  lifecycle {
    precondition {
      condition     = local.group_email != null
      error_message = "Give group_email or org_domain (the group becomes arvid-users@<org_domain>)."
    }
  }
}

# A budget for this project only. It sends emails, it never stops anything.
# The alerts go to Google's default recipients: the billing account's admins and users.
resource "google_billing_budget" "arvid" {
  count    = local.want_budget ? 1 : 0
  provider = google.billed

  billing_account = var.billing_account
  display_name    = "${local.project_id} monthly"

  budget_filter {
    projects = ["projects/${local.project_number}"]
  }

  # No currency_code: Google uses the billing account's currency.
  amount {
    specified_amount {
      units = tostring(var.budget_amount)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 0.9
  }
  threshold_rules {
    threshold_percent = 1.0
  }

  depends_on = [google_project_service.api]
}

# Data Access audit logs for Vertex AI: they record who made each call.
resource "google_project_iam_audit_config" "vertex" {
  count = var.vertex_access_log ? 1 : 0

  project = local.project_id
  service = "aiplatform.googleapis.com"

  audit_log_config {
    log_type = "DATA_READ"
  }
  audit_log_config {
    log_type = "DATA_WRITE"
  }

  depends_on = [google_project_service.api]
}
