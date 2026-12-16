// Invented three-storey building for tests (not a real project).
export function fakeSite() {
  const floors = [], doors = [], stairs = [], topography = [], roofs = [];
  for (const z of [0, 4, 8]) floors.push({ name: `Slab ${z}`, bbox: [100, 200, z - 0.3, 130, 220, z] });
  floors.push({ name: "Roof slab", bbox: [100, 200, 11.7, 130, 220, 12] });
  doors.push({ name: "Main door", bbox: [113, 199.8, 0, 117, 200.2, 2.4] });      // south, wide
  doors.push({ name: "Side door", bbox: [129.8, 210, 0, 130.2, 211, 2.1] });       // east
  doors.push({ name: "Office A", bbox: [105, 210, 0, 106, 210.2, 2.1] });
  doors.push({ name: "Office B", bbox: [120, 205, 0, 121, 205.2, 2.1] });
  doors.push({ name: "L1 Room 1", bbox: [104, 215, 4, 105, 215.2, 6.1] });
  doors.push({ name: "L1 Room 2", bbox: [124, 206, 4, 125, 206.2, 6.1] });
  doors.push({ name: "L2 Room 1", bbox: [110, 212, 8, 111, 212.2, 10.1] });
  stairs.push({ name: "Stair core", bbox: [126, 215, 0, 129, 219, 8] });
  topography.push({ name: "Site terrain", bbox: [40, 140, -2, 190, 280, 0] });
  return { units: "Meters", model_bbox: [40, 140, -2, 190, 280, 12], document: { title: "test" },
    grid_levels: [{ name: "Ground Floor", elevation_m: 0 }, { name: "First Floor", elevation_m: 4 }, { name: "Second Floor", elevation_m: 8 }, { name: "Roof", elevation_m: 12 }],
    elements: { floors, doors, stairs, ramps: [], topography, roofs } };
}
