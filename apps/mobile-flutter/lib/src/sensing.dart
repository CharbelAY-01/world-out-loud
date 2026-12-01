/// Phone sensors for a blind user: motion (steps, tilt, turning), compass heading, floor changes (barometer) and
/// GPS location. Every sensor is OPTIONAL: if the phone lacks it (or the user refuses a permission) the feature is
/// simply off - nothing else depends on it. Sampling is kept low (motion 25 Hz, compass 10 Hz, pressure 1 Hz,
/// GPS every 10 m) and only runs while assistance is on, to save battery.
///
/// The maths lives in small pure classes (StepDetector, TiltMonitor, TurnDetector, CompassMath, FloorTracker) so it
/// is unit-tested without a phone; [DeviceSensors] wires them to the real hardware.
library;

import 'dart:async';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' show Locale;
import 'package:geocoding/geocoding.dart' as geo;
import 'package:geolocator/geolocator.dart';
import 'package:sensors_plus/sensors_plus.dart';

import 'l10n.dart';

// ---------------------------------------------------------------------------------------------- pure logic

/// Counts steps from the accelerometer magnitude (m/s^2): a peak above gravity + [threshold], at least
/// [minGap] after the previous step. "Walking" = 2+ steps in the last 2.5 s.
class StepDetector {
  StepDetector({this.threshold = 1.2, this.minGap = const Duration(milliseconds: 300)});
  final double threshold;
  final Duration minGap;
  int steps = 0;
  final _recent = <DateTime>[];
  double _smooth = 9.81, _prev = 9.81;
  bool _rising = false;
  DateTime _last = DateTime.fromMillisecondsSinceEpoch(0);

  /// Returns true when this sample completed a step.
  bool add(double ax, double ay, double az, DateTime t) {
    final mag = sqrt(ax * ax + ay * ay + az * az);
    _smooth = _smooth * 0.5 + mag * 0.5;
    var step = false;
    if (_smooth > _prev) {
      _rising = true;
    } else if (_rising && _prev > 9.81 + threshold && t.difference(_last) >= minGap) {
      steps++;
      _last = t;
      _recent.add(t);
      step = true;
      _rising = false;
    } else if (_smooth < _prev) {
      _rising = false;
    }
    _prev = _smooth;
    _recent.removeWhere((x) => t.difference(x) > const Duration(milliseconds: 2500));
    return step;
  }

  bool walking(DateTime now) =>
      _recent.where((x) => now.difference(x) <= const Duration(milliseconds: 2500)).length >= 2;
  int stepsSince(DateTime since) => _recent.where((x) => x.isAfter(since)).length;
}

/// Where the BACK camera points, from gravity: 0 deg = straight ahead (phone upright), +90 = at the floor,
/// -90 = at the sky. A hint is due when it stays beyond the limits for [hold].
class TiltMonitor {
  TiltMonitor({this.downLimit = 55, this.upLimit = -35, this.hold = const Duration(seconds: 2)});
  final double downLimit, upLimit;
  final Duration hold;
  double pitch = 0;
  DateTime? _outSince;
  String? _outKind;

  static double pitchOf(double ax, double ay, double az) => atan2(az, ay) * 180 / pi;

  /// "down" (camera at the floor), "up" (at the sky) or null; emitted once per excursion.
  String? add(double ax, double ay, double az, DateTime t) {
    pitch = pitch * 0.8 + pitchOf(ax, ay, az) * 0.2;
    final kind = pitch > downLimit
        ? 'down'
        : pitch < upLimit
        ? 'up'
        : null;
    if (kind == null) {
      _outSince = null;
      _outKind = null;
      return null;
    }
    if (kind != _outKind) {
      _outKind = kind;
      _outSince = t;
      return null;
    }
    if (_outSince != null && t.difference(_outSince!) >= hold) {
      _outSince = null; // once, until the phone comes back within limits
      return kind;
    }
    return null;
  }
}

/// Turning on the spot (gyroscope rad/s): optical-flow obstacle cues are suppressed meanwhile (turning makes the
/// picture sweep, which can look like something approaching).
class TurnDetector {
  TurnDetector({this.rate = 1.0});
  final double rate;
  bool turning = false;
  double _s = 0;
  bool add(double gx, double gy, double gz) {
    _s = _s * 0.7 + sqrt(gx * gx + gy * gy + gz * gz) * 0.3;
    turning = _s > rate;
    return turning;
  }
}

/// Compass heading (deg, 0 = north, clockwise) of the BACK CAMERA from gravity + magnetic field (tilt
/// compensated, same maths as Android's SensorManager.getRotationMatrix). When the phone lies flat, the top of the
/// phone is used instead.
class CompassMath {
  static double? heading(List<double> g, List<double> m) {
    // H = M x G (east), N = G x H (north), in device coordinates
    final hx = m[1] * g[2] - m[2] * g[1], hy = m[2] * g[0] - m[0] * g[2], hz = m[0] * g[1] - m[1] * g[0];
    final hn = sqrt(hx * hx + hy * hy + hz * hz);
    final gn = sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]);
    if (hn < 0.1 || gn < 0.1) return null;
    final ex = hx / hn, ey = hy / hn, ez = hz / hn;
    final ax = g[0] / gn, ay = g[1] / gn, az = g[2] / gn;
    final ny = az * ex - ax * ez, nz = ax * ey - ay * ex;
    final upright = (az.abs() < 0.8); // phone more upright than flat: use the camera axis (-z)
    final east = upright ? -ez : ey;
    final north = upright ? -nz : ny;
    final deg = atan2(east, north) * 180 / pi;
    return (deg + 360) % 360;
  }

  static String cardinal(Lang lang, double deg) {
    const en = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    const fr = ['le nord', 'le nord-est', "l'est", 'le sud-est', 'le sud', 'le sud-ouest', "l'ouest", 'le nord-ouest'];
    final i = ((deg + 22.5) % 360 ~/ 45);
    return (lang == Lang.fr ? fr : en)[i];
  }
}

/// Floor changes from air pressure: ~0.12 hPa per metre. An event fires when the altitude settles 2.6+ m away
/// from the reference for 3 s; stairs if steps were taken meanwhile, else a lift.
class FloorTracker {
  FloorTracker({this.minChangeM = 2.6, this.floorM = 3.0, this.settle = const Duration(seconds: 3)});
  final double minChangeM, floorM;
  final Duration settle;
  double? _ref, _alt;
  DateTime? _awaySince;

  static double altitudeM(double hPa) => 44330.0 * (1 - pow(hPa / 1013.25, 1 / 5.255));

  /// Returns +n / -n floors when a change has settled, else null.
  int? add(double hPa, DateTime t) {
    final a = altitudeM(hPa);
    _alt = _alt == null ? a : _alt! * 0.7 + a * 0.3;
    _ref ??= _alt;
    final d = _alt! - _ref!;
    if (d.abs() < minChangeM) {
      _awaySince = null;
      // slow drift (weather) follows the reference
      _ref = _ref! * 0.995 + _alt! * 0.005;
      return null;
    }
    _awaySince ??= t;
    if (t.difference(_awaySince!) < settle) return null;
    final floors = (d / floorM).round();
    _ref = _alt;
    _awaySince = null;
    return floors == 0 ? (d > 0 ? 1 : -1) : floors;
  }
}

// ---------------------------------------------------------------------------------------------- hardware

class GeoFix {
  GeoFix(this.lat, this.lon, this.accuracyM, this.time, {this.speed});
  final double lat, lon, accuracyM;
  final double? speed;
  final DateTime time;
  Map<String, dynamic> toJson() => {'lat': lat, 'lon': lon, 'acc_m': accuracyM, 'speed': speed};
}

class Place {
  Place({this.landmark, this.street, this.area, this.city, this.district, this.country});

  /// A named place nearby (a school, a shop, a building), if the geocoder knows one.
  final String? landmark, street, area, city, district, country;

  /// Smallest named area: neighbourhood, else town, else district.
  String? get locality => area ?? city ?? district;
}

/// One geocoder result as plain strings (built from the platform placemark; pure so it can be tested).
class RawPlace {
  const RawPlace({
    this.name,
    this.street,
    this.thoroughfare,
    this.subLocality,
    this.locality,
    this.subAdministrativeArea,
    this.country,
  });
  final String? name, street, thoroughfare, subLocality, locality, subAdministrativeArea, country;
}

// Open Location Code ("VGP9+M4"), with or without a trailing town ("VGP9+M4, Baabda").
final _plusCode = RegExp(r'^[23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3}[\s,]*', caseSensitive: false);
final _coords = RegExp(r'-?\d{1,3}[.,]\d{2,}\s*[,;/ ]\s*-?\d{1,3}[.,]\d{2,}');
final _unnamed = RegExp(r'unnamed|sans nom|without name|^route$|^road$|^rue$', caseSensitive: false);

/// A place name worth saying aloud, or null: geocoders in many countries return coordinates,
/// plus codes, house numbers or "Unnamed Road" where they have no real name.
String? cleanPlaceName(String? raw) {
  if (raw == null) return null;
  var s = raw.trim().replaceFirst(_plusCode, '').trim();
  if (s.isEmpty || _coords.hasMatch(s) || _unnamed.hasMatch(s)) return null;
  if (!RegExp(r'\p{L}{2,}', unicode: true).hasMatch(s)) return null; // only digits / symbols
  if (RegExp(r'^\d').hasMatch(s) && s.split(RegExp(r'\s+')).length < 2) return null; // "12", "12B"
  s = s.replaceFirst(RegExp(r'\s+(District|Caza|Qada|Kaza)$', caseSensitive: false), '');
  return s;
}

/// The most precise usable names across all geocoder results (the first one is often the least useful).
Place pickPlace(List<RawPlace> results) {
  String? first(String? Function(RawPlace r) f) {
    for (final r in results) {
      final v = cleanPlaceName(f(r));
      if (v != null) return v;
    }
    return null;
  }

  final street = first((r) => r.thoroughfare) ?? first((r) => r.street);
  final area = first((r) => r.subLocality);
  final city = first((r) => r.locality);
  final district = first((r) => r.subAdministrativeArea);
  final known = {street, area, city, district}.whereType<String>().map((e) => e.toLowerCase()).toSet();
  String? landmark;
  for (final r in results) {
    final n = cleanPlaceName(r.name);
    if (n == null || RegExp(r'^\d').hasMatch(n)) continue; // "12 Rue X" is an address, not a landmark
    final low = n.toLowerCase();
    if (known.any((k) => low == k || low.contains(k) || k.contains(low))) continue;
    landmark = n;
    break;
  }
  return Place(
    landmark: landmark,
    street: street,
    area: area,
    city: city,
    district: district,
    country: first((r) => r.country),
  );
}

/// What this phone has (reported once, shown in Settings, sent to the laptop). ToF is detected, not yet used.
class Capabilities {
  Capabilities({this.gps = false, this.compass = false, this.barometer = false, this.gyro = false, this.tof = false});
  final bool gps, compass, barometer, gyro, tof;
  Map<String, dynamic> toJson() => {'gps': gps, 'compass': compass, 'barometer': barometer, 'gyro': gyro, 'tof': tof};
}

/// Events the app reacts to (all optional).
sealed class SenseEvent {}

class TiltHint extends SenseEvent {
  TiltHint(this.kind);
  final String kind; // down | up
}

class FloorChange extends SenseEvent {
  FloorChange(this.floors, {required this.byStairs});
  final int floors;
  final bool byStairs;
}

class MotionState extends SenseEvent {
  MotionState({required this.walking, required this.turning});
  final bool walking, turning;
}

class LocationUpdate extends SenseEvent {
  LocationUpdate(this.fix);
  final GeoFix fix;
}

/// Injected into AppState (tests use a fake).
/// Why location can or cannot be used: [serviceOff] = the phone's own Location switch is off (permission alone
/// is not enough); [denied] = World Out Loud is not allowed to use it.
enum LocationReady { ok, serviceOff, denied }

abstract class Sensors {
  Stream<SenseEvent> get events;

  /// Checks (and, with [request], asks for) the phone's Location switch and the app permission.
  Future<LocationReady> prepareLocation({bool request = true});
  int get steps;
  double? get heading;
  GeoFix? get lastFix;
  Future<Capabilities> capabilities();
  Future<void> start({required bool location});
  Future<void> stop();
  Future<bool> enableLocation({bool request = true});
  void disableLocation();
  Future<GeoFix?> currentFix();
  Future<Place?> placeOf(GeoFix fix, Lang lang);
}

class DeviceSensors implements Sensors {
  final _out = StreamController<SenseEvent>.broadcast();
  final _subs = <StreamSubscription<dynamic>>[];
  StreamSubscription<Position>? _gps;
  final steps0 = StepDetector();
  final tilt = TiltMonitor();
  final turn = TurnDetector();
  final floors = FloorTracker();
  List<double>? _g, _m;
  bool _walking = false, _turning = false;
  int _lastFloorStepCount = 0;
  @override
  double? heading;
  @override
  GeoFix? lastFix;

  @override
  Stream<SenseEvent> get events => _out.stream;
  @override
  int get steps => steps0.steps;

  static const _caps = MethodChannel('org.worldoutloud/capabilities');

  @override
  Future<Capabilities> capabilities() async {
    Map<dynamic, dynamic> m = const {};
    try {
      m = await _caps.invokeMethod<Map<dynamic, dynamic>>('probe') ?? const {};
    } catch (_) {}
    var gps = false;
    try {
      gps = await Geolocator.isLocationServiceEnabled();
    } catch (_) {}
    return Capabilities(
      gps: gps,
      compass: m['magnetometer'] == true,
      barometer: m['barometer'] == true,
      gyro: m['gyroscope'] == true,
      tof: m['tof'] == true,
    );
  }

  @override
  Future<void> start({required bool location}) async {
    await stop();
    void guard(Stream<dynamic> s, void Function(dynamic) f) {
      _subs.add(s.listen(f, onError: (_) {}, cancelOnError: true)); // missing sensor: that feature stays off
    }

    guard(accelerometerEventStream(samplingPeriod: const Duration(milliseconds: 40)), (e) {
      final a = e as AccelerometerEvent;
      final now = DateTime.now();
      _g = [a.x, a.y, a.z];
      steps0.add(a.x, a.y, a.z, now);
      final hint = tilt.add(a.x, a.y, a.z, now);
      if (hint != null) _out.add(TiltHint(hint));
      _motion(now);
    });
    guard(gyroscopeEventStream(samplingPeriod: const Duration(milliseconds: 40)), (e) {
      final g = e as GyroscopeEvent;
      turn.add(g.x, g.y, g.z);
    });
    guard(magnetometerEventStream(samplingPeriod: const Duration(milliseconds: 100)), (e) {
      final m = e as MagnetometerEvent;
      _m = [m.x, m.y, m.z];
      if (_g != null) heading = CompassMath.heading(_g!, _m!) ?? heading;
    });
    guard(barometerEventStream(samplingPeriod: const Duration(seconds: 1)), (e) {
      final b = e as BarometerEvent;
      final f = floors.add(b.pressure, DateTime.now());
      if (f != null) {
        final stepsDuring = steps0.steps - _lastFloorStepCount;
        _out.add(FloorChange(f, byStairs: stepsDuring >= 8));
      }
      if (f != null || !floors._awaySinceSet) _lastFloorStepCount = steps0.steps;
    });
    if (location) await enableLocation(request: false);
  }

  void _motion(DateTime now) {
    final w = steps0.walking(now), t = turn.turning;
    if (w != _walking || t != _turning) {
      _walking = w;
      _turning = t;
      _out.add(MotionState(walking: w, turning: t));
    }
  }

  static const _loc = MethodChannel('org.worldoutloud/location');

  @override
  Future<LocationReady> prepareLocation({bool request = true}) async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        if (!request) return LocationReady.serviceOff;
        // Android's "Turn on location?" dialog (native side); true once the user accepted it
        final on = await _loc.invokeMethod<bool>('requestOn') ?? false;
        if (!on) return LocationReady.serviceOff;
      }
      var p = await Geolocator.checkPermission();
      if (p == LocationPermission.denied && request) p = await Geolocator.requestPermission();
      if (p == LocationPermission.denied || p == LocationPermission.deniedForever) return LocationReady.denied;
      return LocationReady.ok;
    } catch (_) {
      return LocationReady.serviceOff;
    }
  }

  @override
  Future<bool> enableLocation({bool request = true}) async {
    try {
      if (await prepareLocation(request: request) != LocationReady.ok) return false;
      await _gps?.cancel();
      _gps =
          Geolocator.getPositionStream(
            locationSettings: const LocationSettings(accuracy: LocationAccuracy.best, distanceFilter: 5),
          ).listen((pos) {
            lastFix = GeoFix(pos.latitude, pos.longitude, pos.accuracy, pos.timestamp, speed: pos.speed);
            _out.add(LocationUpdate(lastFix!));
          }, onError: (_) {});
      return true;
    } catch (_) {
      return false;
    }
  }

  @override
  void disableLocation() {
    unawaited(_gps?.cancel());
    _gps = null;
  }

  @override
  Future<GeoFix?> currentFix() async {
    final recent = lastFix;
    final fresh = recent != null && DateTime.now().difference(recent.time) < const Duration(seconds: 20);
    if (fresh && recent.accuracyM <= 30) return recent; // a good, recent GPS fix
    try {
      final p = await Geolocator.checkPermission();
      if (p == LocationPermission.denied || p == LocationPermission.deniedForever) return recent;
      // Ask for satellite precision; a Wi-Fi / cell estimate (often 50-100 m) is only the fallback.
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.best, timeLimit: Duration(seconds: 8)),
      );
      final got = GeoFix(pos.latitude, pos.longitude, pos.accuracy, pos.timestamp, speed: pos.speed);
      if (fresh && recent.accuracyM < got.accuracyM) return recent;
      return lastFix = got;
    } catch (_) {
      return recent;
    }
  }

  @override
  Future<Place?> placeOf(GeoFix fix, Lang lang) async {
    try {
      final g = geo.Geocoding(locale: Locale(lang.code));
      final list = await g.placemarkFromCoordinates(fix.lat, fix.lon);
      if (list.isEmpty) return null;
      return pickPlace([
        for (final p in list)
          RawPlace(
            name: p.name,
            street: p.street,
            thoroughfare: p.thoroughfare,
            subLocality: p.subLocality,
            locality: p.locality,
            subAdministrativeArea: p.subAdministrativeArea,
            country: p.country,
          ),
      ]);
    } catch (_) {
      return null; // no network for the phone's geocoder: coordinates are still shared with the helper
    }
  }

  @override
  Future<void> stop() async {
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    disableLocation();
  }
}

extension on FloorTracker {
  bool get _awaySinceSet => _awaySince != null;
}
