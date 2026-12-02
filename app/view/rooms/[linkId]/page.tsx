// data-room fork: /view keeps the core middleware's public-link behavior.
import RoomVisitor from "@/components/rooms/visitor";

export default function RoomViewPage({
  params,
}: {
  params: { linkId: string };
}) {
  return <RoomVisitor linkId={params.linkId} />;
}
