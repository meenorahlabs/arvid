variable "company" {
  description = "The company's short name, for example acme. Names the new resource group: <company>-arvid."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,23}$", var.company))
    error_message = "company must be lowercase letters, digits and hyphens, start with a letter, and be at most 24 characters."
  }
}

variable "org_domain" {
  description = "A domain of your Microsoft Entra tenant, for example example.com. The plan checks that it belongs to the tenant you are logged in to, so a wrong login is caught before anything is made."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9.-]+\\.[a-z]+$", var.org_domain))
    error_message = "org_domain must be a lowercase domain, like example.com."
  }
}

variable "subscription_id" {
  description = "The Azure subscription that pays for Arvid's AI, as a GUID."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", var.subscription_id))
    error_message = "subscription_id must be a GUID, like 00000000-0000-0000-0000-000000000000."
  }
}

variable "resource_group_name" {
  description = "Optional. The name of the new resource group. Default: <company>-arvid."
  type        = string
  default     = null
}

variable "location" {
  description = "The Azure region of the resource group. Sweden Central is the EU region where the chat model and Voice Live transcription are both offered with EU data zone processing."
  type        = string
  default     = "swedencentral"
  validation {
    condition     = var.location == "swedencentral"
    error_message = "location must be \"swedencentral\": the README's data promise (EU data zone for the OpenAI models, Voice Live in the EU) holds only there."
  }
}

variable "tags" {
  description = "Tags put on the resource group."
  type        = map(string)
  default     = {}
}

# Who may use it.

variable "group_display_name" {
  description = "The name of the Entra group whose members may use Arvid."
  type        = string
  default     = "Arvid users"
}

variable "app_display_name" {
  description = "The name of the app registration. People see it on the sign-in page."
  type        = string
  default     = "Arvid"
}

variable "ai" {
  description = "true: the app also asks for permission to use the AI. false: nothing of the AI is asked for; the app asks for the storage and the sign-in only. Set the same value in the resource-group part. Default true."
  type        = bool
  default     = true
  nullable    = false
}

variable "enforce_app_assignment" {
  description = "true: only members of the group can sign in to the Arvid app at all (needs Microsoft Entra ID P1 or P2). false: anyone in the tenant can sign in, but only group members can use the AI and the meeting storage. Default false."
  type        = bool
  default     = false
}

variable "resource_group_owner_object_id" {
  description = "Optional. The object id of a person (for example a guest who runs the resource-group part) who gets Owner on the resource group only. Empty: nobody is added."
  type        = string
  default     = ""
  validation {
    condition     = var.resource_group_owner_object_id == "" || can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", var.resource_group_owner_object_id))
    error_message = "resource_group_owner_object_id must be empty or a GUID."
  }
}
