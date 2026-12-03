export default function RoomNotificationEmail({
  room,
  email,
  type,
  document,
  time,
  url,
  heading,
}: {
  room: string;
  email: string;
  type: string;
  document?: string;
  time: string;
  url: string;
  heading?: string;
}) {
  return (
    <div>
      <h1>Data Room</h1>
      <p>{heading ?? type.replaceAll("_", " ")}</p>
      <p>Room: {room}</p>
      <p>Viewer: {email || "Unknown"}</p>
      {document && <p>Document: {document}</p>}
      <p>Time: {time}</p>
      <a href={url}>Open room</a>
    </div>
  );
}
