module "eks" {
  count   = local.create_cluster ? 1 : 0
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.31"

  cluster_name    = var.name
  cluster_version = var.kubernetes_version

  vpc_id     = module.vpc[0].vpc_id
  subnet_ids = module.vpc[0].private_subnets

  cluster_endpoint_public_access           = true
  cluster_endpoint_public_access_cidrs     = var.api_allowed_cidrs
  enable_cluster_creator_admin_permissions = true

  cluster_addons = {
    coredns                = {}
    kube-proxy             = {}
    vpc-cni                = {}
    eks-pod-identity-agent = {}
    aws-ebs-csi-driver = {
      pod_identity_association = [{
        role_arn        = module.ebs_csi_pod_identity[0].iam_role_arn
        service_account = "ebs-csi-controller-sa"
      }]
    }
  }

  eks_managed_node_groups = {
    default = {
      instance_types = var.node_instance_types
      min_size       = 1
      max_size       = 3
      desired_size   = var.node_desired_size
    }
  }
}

module "ebs_csi_pod_identity" {
  count   = local.create_cluster ? 1 : 0
  source  = "terraform-aws-modules/eks-pod-identity/aws"
  version = "~> 1.7"

  name                      = "${var.name}-ebs-csi"
  attach_aws_ebs_csi_policy = true
}

# gp3 class for the drift-history volume (EKS only ships gp2).
resource "kubernetes_storage_class_v1" "gp3" {
  count = var.persist_drift_history ? 1 : 0

  metadata { name = "gp3" }
  storage_provisioner    = var.storage_provisioner
  volume_binding_mode    = "WaitForFirstConsumer"
  allow_volume_expansion = true
  parameters             = { type = "gp3" }

  depends_on = [module.eks]
}
