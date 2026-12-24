# deploy/terraform/main.tf
# Minimal Terraform configuration demonstrating the OIDC-authenticated workflow.
# Extend with real resources for your cloud provider.

terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Remote state: configure backend for your environment.
  # backend "s3" {
  #   bucket = "your-tf-state-bucket"
  #   key    = "sorokit-core/terraform.tfstate"
  #   region = "us-east-1"
  # }
}

provider "aws" {
  region = var.aws_region
  # Credentials are injected by the GitHub OIDC role assumption.
  # No static access keys are used here.
}

variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "environment" {
  description = "Deployment environment (staging, production)"
  type        = string
  default     = "staging"
}
