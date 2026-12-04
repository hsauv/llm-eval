#!/usr/bin/env bash
# Build an image for linux/amd64 and push it to its ECR repo (created by Terraform).
#   scripts/build-push.sh llm-eval    [tag]     (default tag: latest)
#   scripts/build-push.sh support-bot [tag]     (default tag: latest)
# Uses AWS_PROFILE / AWS_REGION from the environment.
set -euo pipefail
WHICH="${1:?usage: build-push.sh llm-eval|support-bot [tag]}"
TAG="${2:-latest}"
cd "$(dirname "$0")/.."
case "$WHICH" in
  llm-eval)    OUT=ecr_repository_url;            FILE=Dockerfile ;;
  support-bot) OUT=support_bot_ecr_repository_url; FILE=support_bot/Dockerfile ;;
  *) echo "unknown image: $WHICH" >&2; exit 1 ;;
esac
REPO="$(terraform -chdir=terraform output -raw "$OUT")"
aws ecr get-login-password --region "${AWS_REGION:?set AWS_REGION}" | docker login --username AWS --password-stdin "${REPO%%/*}"
docker buildx build --platform linux/amd64 -f "$FILE" -t "$REPO:$TAG" --push .
