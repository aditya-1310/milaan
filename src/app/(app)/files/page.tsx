import type { Metadata } from "next";
import { SOURCES, type SourceName } from "@/domain/sources";
import { formatDate } from "@/domain/time";
import { listImports } from "@/server/imports";
import { requireSession } from "@/server/session";
import { RemoveUpload } from "@/ui/remove-upload";
import { Uploader } from "@/ui/uploader";

export const metadata: Metadata = { title: "Files" };

export default async function FilesPage() {
  await requireSession();
  const imports = await listImports();
  const reach = (source: SourceName) =>
    imports.reduce<string | null>((max, i) => (i.source === source && i.lastDay && (!max || i.lastDay > max) ? i.lastDay : max), null);

  return (
    <>
      <header className="title-row">
        <div>
          <h1>Add this month&rsquo;s files</h1>
          <p>Drop them all at once, in any order and under any name. Uploading the same file again changes nothing.</p>
        </div>
      </header>
      <Uploader />
      <div className="grid loose" style={{ marginTop: 12 }}>
        <section className="card span-7" aria-labelledby="history">
          <div className="card-head"><h2 id="history">Uploads</h2></div>
          {imports.length === 0 ? <div className="empty"><strong>No files yet</strong>Uploads will be listed here, and any of them can be taken back.</div> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th scope="col">File</th><th scope="col" className="minor">Covers</th><th scope="col" className="right">Rows</th><th scope="col"><span className="visually-hidden">Remove</span></th></tr></thead>
                <tbody>
                  {imports.map((i) => (
                    <tr key={i.id}>
                      <td>
                        {i.label}<div className="small muted ref">{i.filename}</div>
                        {i.rejected.length > 0 && (
                          <details className="small tone-missing"><summary>{i.rejected.length} rows could not be read</summary>
                            <ul>{i.rejected.slice(0, 20).map((r) => <li key={r.line}>Line {r.line}: {r.reason}</li>)}</ul>
                          </details>
                        )}
                      </td>
                      <td className="num small minor">{i.firstDay && i.lastDay ? `${formatDate(i.firstDay)} to ${formatDate(i.lastDay)}` : "No rows"}</td>
                      <td className="right num">{i.rows.toLocaleString("en-IN")}</td>
                      <td className="right"><RemoveUpload id={i.id} name={i.filename} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card span-5" aria-labelledby="needed">
          <div className="card-head"><h2 id="needed">The nine reports we read</h2></div>
          <ul className="facts">
            {(Object.keys(SOURCES) as SourceName[]).map((source) => {
              const day = reach(source);
              return <li key={source}><span>{SOURCES[source].label}</span><span className="num">{day ? `Up to ${formatDate(day)}` : <span className="tag waiting">Not loaded</span>}</span></li>;
            })}
          </ul>
        </section>
      </div>
    </>
  );
}
