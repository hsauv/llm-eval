"""A tiny, synthetic knowledge base (no real customer data)."""

KB = [
    {"id": "refund", "title": "Refund policy",
     "text": "Annual plans can be refunded within 30 days of purchase. Monthly plans are not refundable, but you can cancel at any time and keep access until the end of the billing period."},
    {"id": "cancel", "title": "Cancelling a subscription",
     "text": "You can cancel your subscription from Settings, then Billing, then Cancel plan. Cancellation takes effect at the end of the current billing period and your data is kept for 60 days."},
    {"id": "password", "title": "Resetting your password",
     "text": "To reset your password, choose Forgot password on the sign-in page. A reset link is emailed to you and stays valid for 24 hours. Accounts using single sign-on must reset through their identity provider."},
    {"id": "export", "title": "Exporting your data",
     "text": "Workspace owners can export all data as CSV or JSON from Settings, then Data, then Export. Large exports are prepared in the background and a download link is emailed within one hour."},
    {"id": "sso", "title": "Single sign-on",
     "text": "Single sign-on with SAML 2.0 is available on the Enterprise plan only. Contact your account manager to enable it. SCIM user provisioning is included with Enterprise."},
    {"id": "limits", "title": "API rate limits",
     "text": "The API allows 600 requests per minute per workspace on the Team plan and 3000 requests per minute on Enterprise. Requests over the limit receive HTTP 429 with a Retry-After header."},
    {"id": "invoice", "title": "Invoices and VAT",
     "text": "Invoices are available under Settings, then Billing, then Invoices. Add your VAT number there and it appears on all future invoices. Past invoices cannot be reissued with a new VAT number."},
    {"id": "support-hours", "title": "Support hours",
     "text": "Support is available by email around the clock. Live chat is open on weekdays from 9:00 to 17:00 CET. Enterprise customers also receive a named support engineer."},
    {"id": "seats", "title": "Adding and removing seats",
     "text": "Workspace admins can add or remove seats from Settings, then Billing, then Seats. New seats are charged pro rata for the rest of the billing period. Removed seats are credited at the next renewal."},
    {"id": "security", "title": "Security and compliance",
     "text": "Data is encrypted in transit with TLS 1.2 or higher and at rest with AES-256. The service holds SOC 2 Type II and ISO 27001 certifications. Reports are available under NDA."},
]
