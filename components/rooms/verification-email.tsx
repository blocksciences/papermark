export default function RoomVerificationEmail({ code }: { code: string }) {
  return (
    <html>
      <body style={{ fontFamily: "sans-serif", color: "#111827" }}>
        <h1>Data Room verification</h1>
        <p>Enter this code to verify your email and open the room:</p>
        <p style={{ fontSize: "28px", letterSpacing: "4px" }}>{code}</p>
        <p>
          The code expires in ten minutes. If you did not request access, you
          can ignore this email.
        </p>
      </body>
    </html>
  );
}
