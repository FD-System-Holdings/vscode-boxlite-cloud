export interface DiagnosticMessage {
  summary: string;
  checklist: string[];
}

export function isImagePullError(errOrMessage: unknown): boolean {
  const message =
    errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage ?? '');
  const lower = message.toLowerCase();
  return (
    lower.includes('failed to pull image') ||
    lower.includes('refused the pull') ||
    lower.includes('no registry login') ||
    lower.includes('manifest unknown') ||
    lower.includes('pull access denied') ||
    lower.includes('repository does not exist') ||
    (lower.includes('box state transition failed') &&
      (lower.includes('pull') || lower.includes('image')))
  );
}

export function isImageCatalogLimitError(errOrMessage: unknown): boolean {
  const message =
    errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage ?? '');
  const lower = message.toLowerCase();
  return (
    (lower.includes('image') || lower.includes('catalog')) &&
    (lower.includes('limit') ||
      lower.includes('quota') ||
      lower.includes('20 images') ||
      lower.includes('maximum'))
  );
}

export function formatErrorWithDiagnosis(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (message.includes('Diagnosis:')) {
    return message;
  }
  const diag = diagnoseError(message);
  return `${message}\nDiagnosis: ${diag.summary}`;
}

export function diagnoseError(errorMessage: string, code?: string): DiagnosticMessage {
  const lower = errorMessage.toLowerCase();

  // Check image pull errors before 401/unauthorized because registry pull refusals
  // include "(UNAUTHORIZED)" when an image is private, missing, or untagged.
  if (isImagePullError(errorMessage)) {
    return {
      summary: 'Image Pull Failed',
      checklist: [
        'Check the image reference for typos (short names default to Docker Hub; base, python, and node are BoxLite built-ins)',
        'If the image is private, register a registry login via "BoxLite: Connect Private Registry..." (docs.boxlite.ai/cloud/private-images)',
        'Verify that the requested tag or digest exists in the registry',
        'A create that fails on its image still leaves the box behind without returning its ID — remove it by the box name passed to create()'
      ]
    };
  }

  if (isImageCatalogLimitError(errorMessage)) {
    return {
      summary: 'Image Catalog Limit Reached (20 images)',
      checklist: [
        'Each organization catalog holds up to 20 recorded custom images (built-in images and aliases do not count)',
        'Remove unused custom images from the Images view before booting a new custom image (docs.boxlite.ai/cloud/image-catalog)'
      ]
    };
  }

  if (lower.includes('image') && (lower.includes('404') || lower.includes('not found'))) {
    if (/docker\.io\/library\/[^/\s'"]+\/[^/\s'"]+/i.test(errorMessage)) {
      return {
        summary: 'Image Not Found in BoxLite Catalog (Invalid Docker Hub "library/" Prefix)',
        checklist: [
          'Docker Hub user/org repositories do not use "library/" — use "docker.io/<namespace>/<repo>" (or "<namespace>/<repo>") instead of "docker.io/library/<namespace>/<repo>"',
          'BoxLite\'s Image Catalog only records custom images after a box boots with them (~12s after boot); connecting a private registry stores credentials only',
          'Boot a box with the image via "BoxLite: Use Your Own Image..." to record it in the catalog'
        ]
      };
    }
    return {
      summary: 'Image Not Found in BoxLite Catalog',
      checklist: [
        'BoxLite\'s Image Catalog only records custom images after a box boots with them (~12s after boot). Connecting a private registry stores credentials only.',
        'Verify the image reference and registry login via "BoxLite: Use Your Own Image..." or "BoxLite: Connect Private Registry..."',
        'If you just booted a box with this image, wait ~12s and refresh the Images view'
      ]
    };
  }

  if (lower.includes('certificate_verify_failed') || lower.includes('ssl') && lower.includes('cafile') || lower.includes('ca-certificates')) {
    return {
      summary: 'TLS Certificate Verification Failed for Outbound Proxy',
      checklist: [
        'Configure your HTTP client inside the box to trust the system CA bundle (/etc/ssl/certs/ca-certificates.crt)',
        'In Python urllib, pass ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt")',
        'Do not disable TLS certificate verification; ensure ca-certificates is installed in custom images (docs.boxlite.ai/cloud/secrets)'
      ]
    };
  }

  if (lower.includes('secret') && (lower.includes('header') || lower.includes('missing'))) {
    return {
      summary: 'Secret Configuration Missing Required Headers Mapping',
      checklist: [
        'Supply an explicit headers mapping on Secret, such as {"Authorization": "Bearer {value}"} or {"X-Api-Key": "{value}"}',
        'Verify the guest request already includes the target header with the <BOXLITE_SECRET:name> placeholder (the proxy replaces existing headers and does not add missing ones)'
      ]
    };
  }

  if (lower.includes('secret') || lower.includes('injection') || lower.includes('boxlite_secret')) {
    return {
      summary: 'Secret Proxy Injection Diagnosis',
      checklist: [
        'Verify both the destination hostname in Secret.hosts (without https:// or path) and an existing matching header in the guest request',
        'Use <BOXLITE_SECRET:name> in the guest request header or env var, and keep {value} in Secret.headers',
        'Ensure the box trusts /etc/ssl/certs/ca-certificates.crt for outbound HTTPS requests (docs.boxlite.ai/cloud/secrets)'
      ]
    };
  }

  if (lower.includes('domain_not_owned') || lower.includes('does not own')) {
    return {
      summary: 'Domain Not Owned by Organization',
      checklist: [
        'Reserve or request the domain first via "BoxLite: Request Domain..." or BoxLite Console -> Domains',
        'Pass the full hostname (e.g. my-service.boxliteapp.com), not just the short label',
        'Ensure your active API key belongs to the organization that owns the domain (docs.boxlite.ai/cloud/domains)'
      ]
    };
  }

  if (lower.includes('domain_count_limit_reached')) {
    return {
      summary: 'Organization Domain Allowance Reached',
      checklist: [
        'Your organization already holds its maximum number of platform domains',
        'Unbinding a domain does NOT free a quota slot — reuse an existing unbound domain from the Domains view',
        'Upgrade your plan or request a higher domain allowance in BoxLite Console (docs.boxlite.ai/cloud/domains)'
      ]
    };
  }

  if (lower.includes('subdomain_too_short')) {
    return {
      summary: 'Platform Subdomain Too Short',
      checklist: [
        'Choose a longer subdomain label meeting your organization minimum length requirement',
        'Use lowercase letters, digits, and hyphens (docs.boxlite.ai/cloud/domains)'
      ]
    };
  }

  if (lower.includes('subdomain_taken')) {
    return {
      summary: 'Platform Subdomain Already Taken',
      checklist: [
        'That subdomain is held by another organization — choose a different short name',
        'Check the Domains view to see domains already owned by your organization'
      ]
    };
  }

  if (lower.includes('region_not_supported')) {
    return {
      summary: 'Region Not Supported for Platform Subdomain',
      checklist: [
        'The target box lives in a region served by its own regional proxy',
        'Use the box tunnel URL directly or deploy the box in the default region'
      ]
    };
  }

  if (lower.includes('platform_domain_not_configured')) {
    return {
      summary: 'Platform Domains Not Configured on Server',
      checklist: [
        'This BoxLite deployment does not have a platform domain suffix configured',
        'Check your BOXLITE_REST_URL target or use Box tunnel preview URLs'
      ]
    };
  }

  if (lower.includes('domain_not_ready') || lower.includes('subscription_required') || lower.includes('subscription_not_ready')) {
    return {
      summary: 'Custom Domain Setup or Subscription Incomplete',
      checklist: [
        'Custom domains require an active subscription and completed DNS/HTTPS setup in BoxLite Console -> Domains',
        'Platform subdomains (*.boxliteapp.com) do not require custom DNS or TLS setup'
      ]
    };
  }

  if (lower.includes('502') || lower.includes('unreachable')) {
    return {
      summary: '502 Bad Gateway / Box Unreachable',
      checklist: [
        'Check that your application binds to 0.0.0.0 (not 127.0.0.1 or localhost)',
        'Check guest logs (/tmp/server.log) to ensure the server process started without crashing',
        'Verify outbound network mode is enabled (NIC is active)',
        'Verify inbound network mode is enabled',
        'Ensure the tunnel port matches your server port'
      ]
    };
  }

  if (lower.includes('401') || lower.includes('unauthorized') || (lower.includes('invalid credentials') && !lower.includes('403'))) {
    return {
      summary: '401 Unauthorized / Invalid Credentials',
      checklist: [
        'Verify that your BOXLITE_API_KEY is configured via "BoxLite: Sign In / Set API Key"',
        'Ensure your API key is valid and active on your Cloud environment',
        'Check installed SDK version and API environment (agent.md §5)'
      ]
    };
  }

  if (lower.includes('403') || lower.includes('html login') || lower.includes('forbidden')) {
    return {
      summary: '403 Forbidden / Access Denied',
      checklist: [
        'Check authentication/token and requested URL; do not assume either app health or one particular policy cause (agent.md §5)',
        'Verify that your BOXLITE_API_KEY has permissions for this Cloud environment or requested resource',
        'If this is a private tunnel, provide the X-BoxLite-Access-Token header with your secret token',
        'Do not infer managed database or shared-volume support if accessing volume resources (agent.md §4)',
        'Ensure the requested path is exposed by the running app'
      ]
    };
  }

  if (lower.includes('409') || lower.includes('already ran') || lower.includes('conflict')) {
    return {
      summary: '409 Conflict / Lifecycle Conflict',
      checklist: [
        'Inspect entrypoint: ensure PID 1 remains active in foreground (e.g. using a supervisor loop)',
        'Check if a box with the same name already exists in your account',
        'Inspect box status before retrying creation'
      ]
    };
  }

  if (lower.includes('box networking is disabled') || lower.includes('no guest nic')) {
    return {
      summary: 'Box Networking Permanently Disabled (No Guest NIC)',
      checklist: [
        'This box was created with Outbound Network disabled (no guest NIC provisioned at creation, e.g. Quick Create or Air-Gapped mode)',
        'BoxLite Cloud does not allow enabling outbound networking, inbound access, or tunnels after creation on a no-NIC box',
        'Create a new box with Outbound Network enabled via "BoxLite: Create Box with Options..."'
      ]
    };
  }

  if (
    lower.includes('exceed per-box limit') ||
    lower.includes('exceeds the per-box limit') ||
    lower.includes('requested resources exceed')
  ) {
    return {
      summary: 'Requested Resources Exceed Per-Box Limits',
      checklist: [
        'BoxLite Cloud enforces per-box resource limits (standard rootfs disk limit is 10 GB)',
        'Lower the requested disk size to 10 GB or less (or reduce CPU / memory) in Box options, boxlite.json, or the boxlite.defaultDisk setting',
        'Use a Managed Volume from the Volumes view if your workload needs persistent storage beyond the rootfs limit'
      ]
    };
  }

  if (lower.includes('400') || lower.includes('bad request') || lower.includes('should not exist')) {
    return {
      summary: '400 Bad Request / Schema Validation Error',
      checklist: [
        'Check that request parameters match the BoxLite Cloud REST API schema',
        'Verify unsupported or deprecated fields (such as auto_remove) are not sent in request payload',
        'Ensure auto_stop is 0 (disabled) or at least 60 seconds'
      ]
    };
  }

  if (code === 'NetworkError' || lower.includes('networkerror') || lower.includes('connection refused')) {
    return {
      summary: 'BoxLite Cloud Network Error',
      checklist: [
        'Check internet connectivity and DNS resolution',
        'Verify BOXLITE_REST_URL setting (default: https://api.boxlite.ai)',
        'Check if API environment is reachable and not experiencing downtime'
      ]
    };
  }

  if (lower.includes('checkpoint')) {
    if (lower.includes('stopped') || lower.includes('idle')) {
      return {
        summary: 'Checkpoint Capture Requires Stopped Source Box',
        checklist: [
          'Stop the source box and wait until its status reaches "stopped" before creating a checkpoint',
          'Wait for any pending operations on the source box to complete',
          'Keep the source box stopped and intact until the checkpoint reaches "ready"'
        ]
      };
    }
    if (lower.includes('volume') || lower.includes('secret')) {
      return {
        summary: 'Source Box Attachments Not Supported for Checkpoints',
        checklist: [
          'A source box cannot have attached managed volumes or Secrets when creating a checkpoint',
          'Create a source box without volumes or Secrets, prepare its root disk, stop it, and capture the checkpoint'
        ]
      };
    }
    if (lower.includes('limit') || lower.includes('quota')) {
      return {
        summary: 'Checkpoint Quota / Limit Reached',
        checklist: [
          'List your checkpoints in the Checkpoints explorer and delete unneeded checkpoints',
          'Check your organization checkpoint quota before capturing another box'
        ]
      };
    }
    if (lower.includes('being created') || lower.includes('in use') || lower.includes('being used')) {
      return {
        summary: 'Checkpoint Operation In Progress',
        checklist: [
          'Wait for the active capture or restore operation to finish before deleting or reusing the checkpoint',
          'If a box restoration failed, remove the failed target box before retrying checkpoint deletion'
        ]
      };
    }
  }

  return {
    summary: 'Operation Failed',
    checklist: [
      `Inspect detailed error message: ${errorMessage}`,
      'Check BoxLite Cloud status and your account quota'
    ]
  };
}
