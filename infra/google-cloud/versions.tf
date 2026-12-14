terraform {
  required_version = ">= 1.5.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
  }
}

# Used only by the group and the budget. Cloud Identity and the Billing Budgets
# API reject user credentials unless the request is billed to a project that
# has the API on, so this one provider bills to the project. The default
# provider does not, because the project does not exist yet when
# it is created.
provider "google" {
  alias                 = "billed"
  user_project_override = true
  billing_project       = local.project_name
}

provider "google" {
  # Nothing else is set here. Credentials come from `gcloud auth
  # application-default login`; the project is passed on each resource.
}
