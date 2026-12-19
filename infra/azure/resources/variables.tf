variable "subscription_id" {
  description = "The Azure subscription that pays for Arvid's AI, as a GUID."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", var.subscription_id))
    error_message = "subscription_id must be a GUID, like 00000000-0000-0000-0000-000000000000."
  }
}

variable "resource_group_name" {
  description = "The existing resource group the admin part made (its output resource_group_name)."
  type        = string
}

variable "group_object_id" {
  description = "The object id of the Arvid users group (the admin part's output group_id)."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", var.group_object_id))
    error_message = "group_object_id must be a GUID."
  }
}

variable "app_client_id" {
  description = "The client id of the Arvid sign-in app (the admin part's output app_client_id). It goes into team.json."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", var.app_client_id))
    error_message = "app_client_id must be a GUID."
  }
}

variable "new_meetings" {
  description = "What a new meeting is in the team file: \"team\" (shared with the team) or \"private\"."
  type        = string
  default     = "team"
  nullable    = false
  validation {
    condition     = contains(["team", "private"], var.new_meetings)
    error_message = "new_meetings must be \"team\" or \"private\"."
  }
}

variable "org_domain" {
  description = "A domain of the Microsoft Entra tenant, for example example.com. It goes into ai.json as the sign-in domain."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9.-]+\\.[a-z]+$", var.org_domain))
    error_message = "org_domain must be a lowercase domain, like example.com."
  }
}

variable "company" {
  description = "The company's short name, for example acme. Names the AI resource (<company>-arvid-ai), the usage log and the role, and the storage account unless storage_account_name is given."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,23}$", var.company))
    error_message = "company must be lowercase letters, digits and hyphens, start with a letter, and be at most 24 characters."
  }
}

variable "location" {
  description = "The Azure region. Sweden Central is the EU region where the chat model and Voice Live transcription are both offered with EU data zone processing."
  type        = string
  default     = "swedencentral"
  validation {
    condition     = var.location == "swedencentral"
    error_message = "location must be \"swedencentral\": the README's data promise (EU data zone for the OpenAI models, Voice Live in the EU) holds only there."
  }
}

variable "ai_account_name" {
  description = "Optional. The name of the AI resource, which is also its web address: https://<name>.services.ai.azure.com. It must be unique across all of Azure: 2 to 64 lowercase letters, digits and hyphens. Default: <company>-arvid-ai."
  type        = string
  default     = null
  validation {
    condition     = var.ai_account_name == null || can(regex("^[a-z0-9][a-z0-9-]{1,63}$", var.ai_account_name))
    error_message = "ai_account_name must be 2 to 64 lowercase letters, digits and hyphens, starting with a letter or digit. It becomes the web address Arvid checks (https://<name>.services.ai.azure.com), and Arvid refuses uppercase there."
  }
}

variable "storage_account_name" {
  description = "Optional. The name of the meeting storage account: 3 to 24 lowercase letters and digits, unique across all of Azure. Default: <company without hyphens>arvidmeetings, which must fit the same rule."
  type        = string
  default     = null
  validation {
    condition     = var.storage_account_name == null || can(regex("^[a-z0-9]{3,24}$", var.storage_account_name))
    error_message = "storage_account_name must be 3 to 24 lowercase letters and digits."
  }
}

variable "tags" {
  description = "Tags put on everything the script creates in Azure."
  type        = map(string)
  default     = {}
}

# Models.

variable "chat_model" {
  description = "The chat model (summaries and image descriptions), deployed as Data Zone Standard under its own name. gpt-5.6-terra is the default. gpt-5.4-mini is smaller and weaker, and a subscription can have quota for it already: use it while gpt-5.6-terra has none. A change later replaces the deployment and changes ai.json (see the README)."
  type        = string
  default     = "gpt-5.6-terra"

  validation {
    condition     = contains(["gpt-5.6-terra", "gpt-5.4-mini"], var.chat_model)
    error_message = "chat_model must be gpt-5.6-terra or gpt-5.4-mini."
  }
}

variable "chat_capacity" {
  description = "Capacity units of the chat model's deployment (summaries and image descriptions). One unit is 1,000 tokens and 1 request per minute, so the default 100 is 100,000 tokens and 100 requests per minute for the whole team. A 2-hour meeting summary is about 35,000 tokens in one request."
  type        = number
  default     = 100

  validation {
    condition     = var.chat_capacity >= 1 && var.chat_capacity == floor(var.chat_capacity)
    error_message = "chat_capacity must be a whole number of at least 1."
  }
}

variable "deploy_chat_model" {
  description = "Deploy the chat model. Set false for a first run while the subscription has no quota for it (see the README); the rest is made, and a later run with true adds the model. Live transcription (Voice Live) needs no deployment and works either way. Default true."
  type        = bool
  default     = true
}

variable "phrase_list" {
  description = "Names and terms the live transcription should get right, for example the company name. Example: [\"Acme\", \"Arvid\"]."
  type        = list(string)
  default     = []
}

variable "ai_user_role" {
  description = "The Azure role the group gets on the AI resource. Cognitive Services User covers every data call. Voice Live (live transcription) needs Cognitive Services User, so tightening it to Cognitive Services OpenAI User would cut that off."
  type        = string
  default     = "Cognitive Services User"
}

# Usage insight.

variable "log_retention_days" {
  description = "How long the usage log is kept, in days (30 to 730)."
  type        = number
  default     = 90
  validation {
    condition     = var.log_retention_days >= 30 && var.log_retention_days <= 730 && var.log_retention_days == floor(var.log_retention_days)
    error_message = "log_retention_days must be a whole number from 30 to 730."
  }
}

variable "log_reader_object_ids" {
  description = "Optional. Object ids of the people or groups that may read the usage log (role Log Analytics Reader). Without it only subscription owners can read it."
  type        = list(string)
  default     = []
}

variable "budget_amount" {
  description = "A monthly budget for the resource group, in whole units of the subscription's billing currency. Required: there is no default and no way to skip it."
  type        = number
  nullable    = false
  validation {
    condition     = var.budget_amount > 0 && var.budget_amount == floor(var.budget_amount)
    error_message = "budget_amount must be a whole number above 0."
  }
}

variable "budget_emails" {
  description = "Who gets the budget emails, at 50%, 90% and 100% of the budget and when 100% is forecast. Required, at least one address."
  type        = list(string)
  nullable    = false
  validation {
    condition     = length(var.budget_emails) > 0
    error_message = "budget_emails needs at least one address: the budget alerts must reach someone."
  }
}

variable "lock_resource_group" {
  description = "Put a CanNotDelete lock on the resource group, so nobody deletes it by accident. Default true. See the README, \"Switching off\", for how to remove it."
  type        = bool
  default     = true
}

variable "ai" {
  description = "true: the AI resource, its chat model, its role and its usage log are made, and ai.json is printed. false: none of that is made or printed; the meeting storage is. Set the same value in the admin part. Default true."
  type        = bool
  default     = true
  nullable    = false
}
