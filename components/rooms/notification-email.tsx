export default function RoomNotificationEmail({
  room,
  email,
  type,
  document,
  time,
  url,
}: {
  room: string;
  email: string;
  type: string;
  document?: string;
  time: string;
  url: string;
}) {
  return (
    <div>
      <h1>Data Room</h1>
      <p>{type.replaceAll("_", " ")}</p>
      <p>Room: {room}</p>
      <p>Viewer: {email || "Unknown"}</p>
      {document && <p>Document: {document}</p>}
      <p>Time: {time}</p>
      <a href={url}>Open room</a>
    </div>
  );
}
