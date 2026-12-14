variable "company" {
  description = "The company's short name, for example acme. Names the new project: <company>-arvid."
  type        = string
  default     = null
  validation {
    condition     = var.company == null || can(regex("^[a-z][a-z0-9-]{0,23}$", var.company))
    error_message = "company must be lowercase letters, digits and hyphens, start with a letter, and be at most 24 characters."
  }
}

variable "project_id" {
  description = "Optional. The id of the new project. Default: <company>-arvid."
  type        = string
  default     = null
}

variable "create_group" {
  description = "true: the script creates the group. false: use a group that already exists."
  type        = bool
  default     = true
}

variable "org_domain" {
  description = "Your Google Workspace domain, for example example.com. Gives the group address (arvid-users@<domain>) and is used to find your organization. Needed unless group_email is given and the script does not need to look up the organization."
  type        = string
  default     = null
  validation {
    condition     = var.org_domain == null || can(regex("^[a-z0-9.-]+\\.[a-z]+$", var.org_domain))
    error_message = "org_domain must be a lowercase domain, like example.com."
  }
}

variable "group_display_name" {
  description = "The name of the group, when the script creates it."
  type        = string
  default     = "Arvid users"
}

variable "group_email" {
  description = "The Google group whose members may use Arvid. Default: arvid-users@<org_domain>. With create_group = true it is the address of the new group."
  type        = string
  default     = null
  validation {
    condition     = var.group_email == null || can(regex("^[^@:\\s]+@[^@\\s]+$", var.group_email))
    error_message = "group_email must be an email address."
  }
}

variable "location" {
  description = "The Vertex AI region. Only the EU multi-region \"eu\" is supported."
  type        = string
  default     = "eu"
  validation {
    condition     = var.location == "eu"
    error_message = "location must be \"eu\"."
  }
}

variable "billing_account" {
  description = "Required. The billing account id, like 0X0X0X-0X0X0X-0X0X0X."
  type        = string
  default     = null

  validation {
    condition     = var.billing_account != null && can(regex("^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$", var.billing_account))
    error_message = "billing_account is required: the id from the Billing page, written like 0X0X0X-0X0X0X-0X0X0X."
  }
}

variable "org_id" {
  description = "Optional. The default is the organization found from org_domain. Set this or folder_id, not both."
  type        = string
  default     = null
}

variable "folder_id" {
  description = "Optional. A folder to put the project in instead of the organization root. Not together with org_id."
  type        = string
  default     = null
}

# Usage insight.

variable "budget_amount" {
  description = "A monthly budget for this project, in whole units of the billing account's currency. Sends emails at 50%, 90% and 100% of it. null = no budget."
  type        = number
  default     = null
  validation {
    condition     = var.budget_amount == null ? true : (var.budget_amount > 0 && var.budget_amount == floor(var.budget_amount))
    error_message = "budget_amount must be a whole number above 0, or null."
  }
}

variable "vertex_access_log" {
  description = "Log who calls Vertex AI (Data Access audit logs), and switch on the Logging API to read them. Default true."
  type        = bool
  default     = true
}
