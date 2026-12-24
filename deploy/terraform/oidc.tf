# deploy/terraform/oidc.tf
# Creates the GitHub Actions OIDC provider and a least-privilege IAM role
# that workflows can assume without storing static credentials.
#
# Run this once per AWS account with a user that has IAM permissions:
#   terraform apply -target=aws_iam_openid_connect_provider.github
#   terraform apply -target=aws_iam_role.github_actions

locals {
  github_org  = "DevPreshie"
  github_repo = "core"
  # Restrict assumption to specific branches/environments for least privilege.
  allowed_subjects = [
    "repo:${local.github_org}/${local.github_repo}:ref:refs/heads/main",
    "repo:${local.github_org}/${local.github_repo}:environment:production",
    "repo:${local.github_org}/${local.github_repo}:environment:staging",
  ]
}

resource "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"

  client_id_list = ["sts.amazonaws.com"]

  # GitHub's OIDC thumbprint – update when GitHub rotates its certificate.
  # See: https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

data "aws_iam_policy_document" "github_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = local.allowed_subjects
    }
  }
}

resource "aws_iam_role" "github_actions" {
  name               = "sorokit-core-github-actions"
  assume_role_policy = data.aws_iam_policy_document.github_assume_role.json
  description        = "Assumed by GitHub Actions via OIDC – no static credentials."

  tags = {
    ManagedBy   = "terraform"
    Repository  = "${local.github_org}/${local.github_repo}"
    Environment = var.environment
  }
}

# Least-privilege policy: plan + apply scope only.
# Extend with the specific resource permissions your infrastructure requires.
data "aws_iam_policy_document" "terraform_plan_apply" {
  # Allow reading current state (required for plan).
  statement {
    effect    = "Allow"
    actions   = ["sts:GetCallerIdentity"]
    resources = ["*"]
  }

  # Extend with resource-specific permissions, e.g.:
  # statement {
  #   effect    = "Allow"
  #   actions   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
  #   resources = ["arn:aws:s3:::your-tf-state-bucket/*"]
  # }
}

resource "aws_iam_role_policy" "terraform_plan_apply" {
  name   = "terraform-plan-apply"
  role   = aws_iam_role.github_actions.id
  policy = data.aws_iam_policy_document.terraform_plan_apply.json
}

output "github_actions_role_arn" {
  description = "ARN of the IAM role assumed by GitHub Actions via OIDC."
  value       = aws_iam_role.github_actions.arn
}
