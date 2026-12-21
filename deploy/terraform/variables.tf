# deploy/terraform/variables.tf
# Shared variable declarations.

variable "tags" {
  description = "Common tags applied to all resources."
  type        = map(string)
  default = {
    Project   = "sorokit-core"
    ManagedBy = "terraform"
  }
}
