locals {
  create_cluster = var.existing_cluster_name == ""
  cluster_name   = local.create_cluster ? module.eks[0].cluster_name : var.existing_cluster_name
}

# Single read path for both modes: a cluster we just built, or one made in the console.
data "aws_eks_cluster" "this" {
  name       = local.cluster_name
  depends_on = [module.eks]
}
