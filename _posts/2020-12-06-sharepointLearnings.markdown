---
title: "Integrating SharePoint with an Angular SPA: errors and fixes"
date: 2020-12-06 00:00:00 +0300
description: Ten Azure AD, MSAL and SharePoint errors we hit while connecting an Angular single-page app to a corporate SharePoint site, and how we got past each one.
image: /assets/img/sharepoint-big.png
image_alt: SharePoint logo
tags: [SharePoint, Angular, MSAL, Azure AD, JavaScript]
---

## The requirement

While building Nuage WhiteLabelStudio we needed to store documents in an organised way. Following our organisation's approved tooling, we chose SharePoint as the document store. Connecting the Angular single-page app to the corporate SharePoint site, though, surfaced a long series of errors. This post records each one and how we resolved it, so the next integration goes faster.

We used Microsoft's official [MSAL library for Angular](https://github.com/AzureAD/microsoft-authentication-library-for-js) for authentication throughout. Application, API and tenant IDs below are replaced with placeholders.

## Errors and fixes

### 1. AADSTS50194: application is not multi-tenant

After registering the app in the [Azure portal](https://portal.azure.com/) and adding its client ID to the Angular configuration, sign-in failed with:

```text
AADSTS50194: Application '<client-id>'(Nuage-WhiteLabelStudio) is not configured as a multi-tenant application. Usage of the /common endpoint is not supported for such applications created after '10/15/2018'. Use a tenant-specific endpoint or configure the application to be multi-tenant.
```

We were calling Microsoft Graph through the `common` endpoint. Using our organisation's tenant ID in the authority fixed it.

### 2. AADSTS50011: reply URL mismatch

```text
AADSTS50011: The reply URL specified in the request does not match the reply URLs configured for the application: '<client-id>'.
```

The redirect URI configured in the Azure portal did not match the application's actual redirect URI. Making the two identical resolved it.

### 3. AADSTS65001: consent not granted

```text
AADSTS65001: The user or administrator has not consented to use the application with ID '<client-id>' named 'Nuage-WhiteLabelStudio'. Send an interactive authorization request for this user and resource.
```

This is the most common error, and the message is a little misleading. Usually it means SharePoint needs a one-time consent that lets WhiteLabelStudio act on the user's behalf. We changed the code to open an interactive popup so users could grant it.

### 4. API permission the organisation has not enabled

```text
("api://<api-id>") that your organization "<tenant-id>" has not subscribed to or enabled. Contact your IT Admin to review the configuration of your service subscriptions.
```

This is a configuration issue: the app only needs the SharePoint API permissions. The official MSAL sample adds an extra custom API permission to show how it is done, and we had kept it. Removing it fixed the error.

### 5. Token renewal timeout

```text
ClientAuthError: Token renewal operation failed due to timeout.
Error monitorWindowForHash unable to find hash in url, timing out
```

As the message says, this appears when the token renewal request times out.

### 6. Access denied on a private team site

```json
{"error":{"code":"-2147024891, System.UnauthorizedAccessException","message":{"lang":"en-US","value":"Access denied. You do not have permission to perform this action or access this resource."}}}
```

We hit this when reading or creating a folder in our closed team SharePoint site, which the signed-in account had no permission on.

### 7. Multi-factor authentication required

```text
{"error_description":"Invalid JWT token. No certificate thumbprint specified in token header."}
AADSTS50076: Due to a configuration change made by your administrator, or because you moved to a new location, you must use multi-factor authentication to access '00000003-0000-0000-c000-000000000000'.
Error when acquiring token for scopes: AllSites.Write InteractionRequiredAuthError: AADSTS50076: Due to a configuration change made by your administrator, or because you moved to a new location, you must use multi-factor authentication to access '00000003-0000-0000-c000-000000000000'.
AADSTS650053: The application 'WhiteLabelStudio' asked for scope 'allsites.write' that doesn't exist on the resource '00000003-0000-0000-c000-000000000000'. Contact the app vendor.
```

The first time a user grants WhiteLabelStudio access, they must complete multi-factor authentication.

### 8. AADSTS53000: device is not compliant

```text
InteractionRequiredAuthError: AADSTS53000: Device is not in required device state: compliant. Conditional Access policy requires a compliant device, and the device is not compliant. The user must enroll their device with an approved MDM provider like Intune.
```

This was the crucial one. Our organisation restricts SharePoint API access to Intune-registered devices, so the API can only be called from managed machines. We moved development and testing from personal devices to the organisation's VDI.

### 9. Leading or trailing spaces in folder names

```json
{
  "error": {
    "code": "invalidRequest",
    "message": "The provided name cannot contain leading, or trailing, spaces.",
    "innerError": {
      "date": "2020-09-08T12:12:53",
      "request-id": "41a6868f-ddc2-4691-85fc-57125def416f"
    }
  }
}
```

SharePoint rejects folder names with leading or trailing spaces, in line with Microsoft's naming rules. Trim names before creating folders.

### 10. Illegal characters in folder names

```json
{
  "error": {
    "code": "invalidRequest",
    "message": "The provided name cannot contain any illegal characters.",
    "innerError": {
      "date": "2020-09-08T14:51:29",
      "request-id": "b9b509cc-c2e7-45bc-9b40-1d38eca77fe7"
    }
  }
}
```

An extension of the previous error: some characters are not allowed in folder names under the organisation's standards. Validate names before sending them.

## Takeaways

Having worked through all of this, integrating WhiteLabelStudio with other Microsoft 365 services such as Outlook Calendar and Teams is now much easier, and opens up new use cases. For example, surfacing the BizDev team's calendar would show who met a customer and when, giving the team the context it needs for the next engagement.
