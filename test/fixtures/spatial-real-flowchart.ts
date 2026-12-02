// The flowchart from the October 9 headset report: both class styling and a dotted relationship.
export const reportedSpatialFlowchart = `flowchart TB
  subgraph BEFORE["Before · master"]
    oldEvents["Customer, staff and<br/>availability notifications"]
    oldShared["Shared notification sender"]
    oldPush["Firebase push<br/>filtered by preferences"]
    oldEmail["Gmail email, when configured<br/>recipients grouped in BCC"]
    oldEvents --> oldShared
    oldShared --> oldPush
    oldShared --> oldEmail
  end
  subgraph AFTER["After · feature/resend-email"]
    status["Admin confirms or rejects<br/>a booking"]
    split["Independent push and email<br/>failures isolated"]
    other["Staff booking events<br/>and availability alerts"]
    push["Firebase push<br/>filtered by preferences"]
    enabled{"Resend key present<br/>and configuration valid?"}
    skipped["Email skipped"]
    content["Read owner's stored email<br/>Render English or Bulgarian<br/>HTML and plain text"]
    resend["Resend SMTP over TLS<br/>sender on notify.bookinggood.net"]
    owner["Booking owner receives email"]
    settings["Settings: Browser push notifications<br/>explains that email is separate"]
    status --> split
    split --> push
    split --> enabled
    other --> push
    enabled -->|No| skipped
    enabled -->|Yes| content
    content -->|Valid recipient address| resend
    resend --> owner
    settings -. controls push only .-> push
  end
  classDef retired fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  classDef changed fill:#dcfce7,stroke:#16a34a,color:#14532d
  class oldShared,oldEmail retired
  class split,enabled,content,resend,settings changed
`;
