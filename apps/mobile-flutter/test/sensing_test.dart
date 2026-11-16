import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/sensing.dart';

DateTime at(int ms) => DateTime.fromMillisecondsSinceEpoch(1000000 + ms);

void main() {
  test('steps: a walking rhythm (~2 steps/s) is counted, standing still is not', () {
    final d = StepDetector();
    for (var ms = 0; ms < 5000; ms += 40) {
      final bounce = 3.0 * sin(2 * pi * 2.0 * ms / 1000); // 2 Hz vertical bounce
      d.add(0, 9.81 + bounce, 0, at(ms));
    }
    expect(d.steps, inInclusiveRange(8, 11));
    expect(d.walking(at(5000)), isTrue);
    final still = StepDetector();
    for (var ms = 0; ms < 5000; ms += 40) {
      still.add(0, 9.81 + 0.2 * sin(ms / 30), 0, at(ms));
    }
    expect(still.steps, 0);
    expect(still.walking(at(5000)), isFalse);
  });

  test('tilt: camera at the floor for 2 s -> one "down" hint; upright -> none', () {
    final t = TiltMonitor();
    final hints = <String>[];
    for (var ms = 0; ms < 4000; ms += 40) {
      final h = t.add(0, 2.0, 9.6, at(ms)); // phone nearly flat, back camera to the floor
      if (h != null) hints.add(h);
    }
    expect(hints, ['down']);
    final up = TiltMonitor();
    for (var ms = 0; ms < 4000; ms += 40) {
      expect(up.add(0, 9.8, 0.5, at(ms)), isNull); // held upright, camera forward
    }
  });

  test('turning on the spot is detected from the gyroscope', () {
    final t = TurnDetector();
    for (var i = 0; i < 10; i++) {
      t.add(0, 2.0, 0);
    }
    expect(t.turning, isTrue);
    for (var i = 0; i < 20; i++) {
      t.add(0, 0.05, 0);
    }
    expect(t.turning, isFalse);
  });

  test('compass: phone upright, camera toward magnetic north -> ~0 deg; toward east -> ~90 deg', () {
    // device axes: x right, y up (top of the phone), z out of the screen; the back camera looks along -z.
    // Upright phone: gravity reading along +y. Field points north (and down into the ground).
    final g = [0.0, 9.8, 0.0];
    final north = CompassMath.heading(g, [0.0, -20.0, -30.0])!; // camera (-z) toward north: field has -z component
    expect(north < 10 || north > 350, isTrue, reason: '$north');
    final east = CompassMath.heading(g, [-30.0, -20.0, 0.0])!; // north is to the user's left (-x)
    expect(east, closeTo(90, 10));
    expect(CompassMath.cardinal(Lang.en, 92), 'east');
    expect(CompassMath.cardinal(Lang.fr, 350), 'le nord');
  });

  test('barometer: ~3.6 m higher for a while = one floor up; slow weather drift = nothing', () {
    final f = FloorTracker();
    var ms = 0;
    int? event;
    for (; ms < 10000; ms += 1000) {
      event ??= f.add(1013.25, at(ms));
    }
    for (; ms < 20000; ms += 1000) {
      event ??= f.add(1012.82, at(ms)); // -0.43 hPa ~ +3.6 m
    }
    expect(event, 1);
    final drift = FloorTracker();
    int? e2;
    for (var i = 0; i < 600; i++) {
      e2 ??= drift.add(1013.25 - i * 0.0005, at(i * 1000)); // 0.3 hPa over 10 minutes
    }
    expect(e2, isNull);
  });

  group('place names', () {
    test('coordinates, plus codes, unnamed roads and bare numbers are never spoken', () {
      expect(cleanPlaceName('33.861749, 35.522755'), isNull);
      expect(cleanPlaceName('VGP9+M4'), isNull);
      expect(cleanPlaceName('VGP9+M4, Baabda'), 'Baabda');
      expect(cleanPlaceName('Unnamed Road'), isNull);
      expect(cleanPlaceName('Route sans nom'), isNull);
      expect(cleanPlaceName('12'), isNull);
      expect(cleanPlaceName('  '), isNull);
      expect(cleanPlaceName('Baabda District'), 'Baabda');
      expect(cleanPlaceName('Rue Sami El Solh'), 'Rue Sami El Solh');
    });

    test('the most precise names are taken from all results, not only the first', () {
      final p = pickPlace(const [
        RawPlace(name: 'VGP9+M4', street: '33.861749, 35.522755', subAdministrativeArea: 'Baabda District'),
        RawPlace(
          name: 'Université Antonine',
          street: 'Rue Mar Roukoz',
          thoroughfare: 'Rue Mar Roukoz',
          subLocality: 'Hadat',
          locality: 'Baabda',
        ),
      ]);
      expect(p.landmark, 'Université Antonine');
      expect(p.street, 'Rue Mar Roukoz');
      expect(p.area, 'Hadat');
      expect(p.city, 'Baabda');
      expect(p.district, 'Baabda');
      expect(p.locality, 'Hadat');
    });

    test('a name that only repeats the street or the town is not a landmark', () {
      final p = pickPlace(const [
        RawPlace(name: '12 Rue Hamra', thoroughfare: 'Rue Hamra', locality: 'Beirut'),
        RawPlace(name: 'Rue Hamra', thoroughfare: 'Rue Hamra', locality: 'Beirut'),
      ]);
      expect(p.landmark, isNull);
      expect(p.street, 'Rue Hamra');
    });
  });
}
