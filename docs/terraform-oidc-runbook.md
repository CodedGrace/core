# Terraform OIDC Authentication Runbook

This runbook documents how GitHub Actions authenticates to AWS for Terraform
plan and apply operations using OpenID Connect (OIDC), and confirms that no
static long-lived credentials are stored in repository or organisation secrets.

## Why OIDC

Static cloud credentials (access key + secret) stored in GitHub Secrets are a
standing risk:

- They are long-lived and can be leaked through log output, forked PRs, or
  supply-chain compromises.
- Rotation is a manual, error-prone process.

OIDC eliminates both problems: GitHub issues a short-lived, cryptographically
signed token for each workflow run; AWS STS exchanges it for temporary
credentials valid only for the duration of the job.

## Architecture

```
GitHub Actions job
  │
  ├─ requests OIDC token from GitHub (id-token: write permission)
  │
  └─► AWS STS AssumeRoleWithWebIdentity
        │  validates:  aud = sts.amazonaws.com
        │              sub = repo:DevPreshie/core:ref:refs/heads/main
        │
        └─► returns temporary credentials (15-minute session)
              │
              └─► Terraform plan / apply
```

## One-time setup

### 1. Bootstrap the OIDC provider and IAM role

You need a user or role with IAM permissions to create the OIDC provider and
the role.  Run this once per AWS account:

```bash
cd deploy/terraform
terraform init
terraform apply -target=aws_iam_openid_connect_provider.github \
                -target=aws_iam_role.github_actions \
                -target=aws_iam_role_policy.terraform_plan_apply
```

Note the `github_actions_role_arn` output value.

### 2. Set the role ARN as a repository variable (not a secret)

The role ARN is not sensitive – it is a configuration value.

```bash
gh variable set AWS_OIDC_ROLE_ARN --body "arn:aws:iam::<account>:role/sorokit-core-github-actions"
gh variable set AWS_REGION --body "us-east-1"
```

### 3. Remove static credentials

Verify no `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` secrets remain in
repository or organisation settings:

```bash
gh secret list
# Expected: neither AWS_ACCESS_KEY_ID nor AWS_SECRET_ACCESS_KEY appears
```

Delete any that remain:

```bash
gh secret delete AWS_ACCESS_KEY_ID   || true
gh secret delete AWS_SECRET_ACCESS_KEY || true
```

## Rotation-free operation

No rotation is required.  The OIDC token is issued per-job by GitHub and has
a 5-minute validity.  The IAM role session is 15 minutes by default.

If GitHub rotates its OIDC certificate (rare), update the `thumbprint_list` in
`deploy/terraform/oidc.tf` and re-apply with a privileged user.

## Least-privilege scope

The `sorokit-core-github-actions` IAM role policy is defined in
`deploy/terraform/oidc.tf` under `terraform_plan_apply`.  Extend it only with
the resource permissions your infrastructure actually requires.

The `condition` block in the trust policy restricts assumption to:

- `refs/heads/main` (direct pushes)
- `environment:production`
- `environment:staging`

Pull-request workflows running from forks or feature branches cannot assume
this role.

## Verifying authentication in CI

The `Configure AWS credentials (OIDC)` step in
`.github/workflows/terraform-drift.yml` prints the assumed role ARN on
success.  Confirm it matches the value set in `AWS_OIDC_ROLE_ARN`.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| `Error: Not authorized to perform sts:AssumeRoleWithWebIdentity` | `id-token: write` permission missing from job | Add `permissions: id-token: write` to the job |
| `InvalidIdentityToken` | Wrong `aud` or `sub` condition | Check trust policy conditions match the workflow |
| `AccessDenied` on a resource | Role policy too narrow | Add the missing permission to `terraform_plan_apply` |
| Thumbprint mismatch | GitHub rotated OIDC cert | Update `thumbprint_list` in `oidc.tf` |
