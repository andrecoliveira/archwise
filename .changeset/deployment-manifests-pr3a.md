---
'@archwise/application': patch
'@archwise/analyzers': patch
'@archwise/cli': patch
'@archwise/web': patch
'@archwise/test-fixtures': patch
---

Archwise reads Dockerfiles and Kubernetes manifests as data. A Dockerfile lists its base image and exposed ports on the package in its directory and makes a library a deployable service. A Kubernetes `Deployment`, `StatefulSet` or `CronJob` attaches to the package its image is named like, with replicas and ports (a `Service` adds its ports to the one workload it selects). Otherwise, a workload with a known infrastructure image (`postgres`, `rabbitmq`, …) is an observed datastore or queue, and any other is a service of its own. A CronJob is a scheduled job. Deployments appear under a new Deployment heading in the inspector's Details. Environment variables, commands, volumes, Secrets and Dockerfile `ENV`, `ARG` and `RUN` lines are never stored; Helm templates and Kustomize overlays are reported as not analyzed. Because the analyzer set changes, every project records a new revision.
