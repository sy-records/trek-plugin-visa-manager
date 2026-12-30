# Passports & Visas

English | [简体中文](README.zh-CN.md)

A TREK page plugin for your personal passports, visas, visa applications and border crossings. Version **1.2.0** supports TREK **>=5.0.0 <6.0.0**, using plugin API v1. [Trip sharing](#trip-sharing) is available starting with TREK **5.3.1**.

[Setup](#setup) · [Screenshots](#screenshots) · [Permissions](#permissions) · [Development and releases](CONTRIBUTING.md)

## What it does

- **Passports:** keep current and archived passports, including the holder, number, issuing country or region, issue date and expiry date. Passports within their validity dates appear first in passport selectors; historical passports remain selectable.
- **Visas:** record the destination, type, number, validity dates, entry allowance and allowed days per stay. A valid visa can remain associated with an old passport while you record travel using a new passport.
- **Applications:** keep separate attempts for the same country, with Submitted, Under review, Approved, Refused or Withdrawn status. Each record includes an application location, application date, optional decision date and notes. An approved application can create one linked visa after you enter its visa details. A refusal does not create a usable visa. Unlink or delete the linked visa before changing an application's result, passport or country.
- **Border crossings:** choose the departure country or region, then the arrival country or region and crossing date. Cities or border checkpoints are optional. Add a return date to save two crossings together. The return reverses the countries or regions and uses the same passport. Each crossing can be edited separately, and a visa is optional.
- **Hong Kong and Macao permits:** optionally enable a separate permit and crossing module in the plugin's instance settings. Keep the permit and its current Hong Kong and Macao endorsements, choose from six endorsement types, use built-in port lists, and track used and remaining endorsement entries from recorded visits.
- **Language:** the interface, confirmations and validation messages follow TREK's interface language. Date fields use the browser's native date picker. English is the default and fallback; Simplified Chinese is also included. Switching languages preserves an open form's unsaved values.

TREK counts linked entries dated today or earlier. A blank entry allowance means unlimited entries. You can override the calculated balance with a fixed number, including zero. **A fixed balance stays the same after later crossings.** Adjust it manually or clear it to resume automatic counting.

Notes include adjustment reasons from older records. Unlink or remove dependent records before deleting a passport, visa or application.

The plugin loads records when opened and after a successful create, edit or delete. A Retry button appears only when loading fails. Deletion uses TREK's shared confirmation dialog.

## Trip sharing

**Trip sharing requires TREK 5.3.1 or later.** On TREK 5.0.0 through 5.3.0, you can still manage personal documents and link border crossings to trips from the standalone page, but the **Passports & Visas** tab won't appear in the trip planner.

After upgrading the plugin to 1.2.0, an administrator must re-enable it under **Admin → Plugins**. When prompted, review the new permission to read trips (`db:read:trips`) and select **Approve & turn on**.

Open **Passports & Visas** inside a trip and choose documents from your personal archive. Select **Sharing** to grant individual trip members **Read only** or **Manage** access. Access starts private and covers this trip's selections, including later additions. Readers see masked numbers. Managers can reveal numbers and create, edit or delete the owner's trip crossings. Only the owner can change selections, original documents or sharing. Document notes and applications stay private. Crossing notes are shared with the crossing.

Choose a document owner to switch views. Check the suggested trip dates before saving and clear the return date for one-way travel. Removing a selection hides its crossings in this trip while keeping them in the owner's archive. Membership and grants are checked on each request. A departing member immediately loses access. The next trip view clears grants for absent members. TREK supplies only the current roster, so leaving and rejoining between reads may preserve a grant. Choose **No access** in Sharing to revoke it permanently.

Use **Link to trip** in your personal archive when creating or editing a crossing, including Hong Kong and Macao crossings. Choose a trip you own or have joined. New crossings are unlinked by default. Both legs of a new round trip use the same trip. If the destination trip needs additional documents or other members have access, review the documents and sharing permissions before saving. Canceling keeps your form open.

You can open the linked trip from the crossing. Only the record owner can change the trip or select **No linked trip** in their personal archive. Each change affects only the crossing being edited. The original trip keeps its documents, sharing settings and any other leg of the journey.

## Screenshots

The screenshots use demonstration data. User-entered names and notes are preserved in their original language.

![Visa records](docs/screenshot.png)

![Application outcomes](docs/applications.png)

## Permissions

| Permission | Purpose |
| --- | --- |
| `db:read:trips` | Read the current trip, its dates and members to validate access and offer sharing. |
| `db:own` | Store the plugin's records in its isolated SQLite database, scoped to the authenticated TREK account. |
| `hook:user-data` | Include these records in TREK's account data export and erase them when that account is deleted. |

Sharing is off by default and applies to one trip at a time. The plugin requests no outbound network access, notifications or scheduled jobs. Record cards mask document numbers, which are visible when editing. The plugin stores records in TREK's plugin database without additional field-level encryption. Back up that database with your instance and restrict access to its files.

## Setup

1. In **Admin → Plugins**, install **Passports & Visas** from the TREK registry. For manual installation, download [`plugin.zip`](https://github.com/sy-records/trek-plugin-visa-manager/releases/latest/download/plugin.zip) and choose **Upload plugin**.
2. Review the [three permissions](#permissions) and enable the plugin. When upgrading from a version before 1.2.0, approve `db:read:trips` when prompted.
3. Open **Passports & Visas** in the navigation. To enable Hong Kong and Macao permits, open **⋯ → Instance settings** on the plugin row.

See [Contributing](CONTRIBUTING.md) to build, test or release the plugin.

## License

[AGPL-3.0-only](LICENSE), consistent with the TREK shared components included in this plugin.
