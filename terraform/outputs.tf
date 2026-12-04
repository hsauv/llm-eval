output "cluster_name" {
  value = local.cluster_name
}

output "kubeconfig_command" {
  value = "aws eks update-kubeconfig --name ${local.cluster_name} --region ${var.aws_region}"
}

output "grafana_url" {
  value = data.grafana_cloud_stack.this.url
}


output "argocd_port_forward" {
  value = "kubectl -n argocd port-forward svc/argocd-server 8081:443   # user: admin"
}
