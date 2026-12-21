import Link from "next/link";

export function NoData() {
  return (
    <div className="card empty">
      <strong>No orders yet</strong>
      <p>Add the store orders, gateway reports, courier remittances and bank statement for a month.</p>
      <p style={{ marginTop: 16 }}><Link className="button primary" href="/files">Add files</Link></p>
    </div>
  );
}
