export default function RoomInvitationEmail({
  roomName,
  url,
  customMessage,
}: {
  roomName: string;
  url: string;
  customMessage?: string;
}) {
  return (
    <html>
      <body style={{ fontFamily: "sans-serif", color: "#111827" }}>
        <h1>Data Room invitation</h1>
        <p>You have been invited to {roomName}.</p>
        {customMessage && (
          <p style={{ whiteSpace: "pre-wrap" }}>{customMessage}</p>
        )}
        <p>
          <a href={url}>Open room</a>
        </p>
        <p>
          Verify your email when prompted to access the room. The room&apos;s
          link expiry and access rules apply.
        </p>
      </body>
    </html>
  );
}
