"""Real Market Flask routes over stdio; disposable SQLite and local fake pinning.

No HTTP server, external storage or credentials. Chain responses are snapshots
from the parent test's real in-memory HSD regtest chain, not fabricated coins.
"""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, os.environ['BOB_MARKET_SOURCE'])
from app import create_app
from app.models import db, Listing, PendingListing

snapshot = {}
pins = []

def pin(path):
    data = Path(path).read_bytes()
    pins.append(data)
    return 'local-fixture-' + hashlib.sha256(data).hexdigest()

with tempfile.TemporaryDirectory(prefix='bob-renewal-market-') as folder:
    app = create_app({'TESTING': True, 'SQLALCHEMY_DATABASE_URI': 'sqlite:///:memory:',
                      'UPLOAD_FOLDER': folder, 'RATELIMIT_ENABLED': False,
                      'ALLOWED_PROOF_NETWORKS': ['regtest'], 'HSD_HTTP_URL': None,
                      'GFAVIP_WEBHOOK_URL': '', 'MARKETPLACE_FEE_RATE': 0})
    with app.app_context(), \
         patch('app.blueprints.api.get_hsd_status_payload', side_effect=lambda: (snapshot['chain'], 200)), \
         patch('app.blueprints.api._fetch_hsd_coin', side_effect=lambda *args: (snapshot.get('coin'), None)), \
         patch('app.blueprints.api._fetch_hsd_name_info', side_effect=lambda *args: (snapshot['nameInfo'], None)), \
         patch('app.blueprints.api.pin_to_ipfs', side_effect=pin), \
         patch('app.blueprints.api.send_gfavip_webhook'), \
         patch('requests.sessions.Session.request', side_effect=AssertionError('Unexpected network request')):
        db.create_all()
        client = app.test_client()
        for line in sys.stdin:
            try:
                request = json.loads(line)
                snapshot = request['snapshot']
                assert snapshot['chain']['network'] == 'regtest'
                if request.get('seed'):
                    from datetime import datetime, timezone
                    proof = request['seed']
                    row = Listing(name=proof['name'], price_hns=proof['data'][0]['price'] / 1e6,
                                  seller_hns_address=proof['paymentAddr'], ipfs_cid='local-original',
                                  proof_json=proof, expires_at=datetime.fromtimestamp(proof['expiresAt'], timezone.utc).replace(tzinfo=None),
                                  status='active', description='Regtest seller description')
                    db.session.add(row)
                    db.session.commit()
                    result = {'status': 200, 'body': {'seeded': True}, 'pins': len(pins)}
                elif request.get('status'):
                    row = Listing.query.first()
                    row.status = request['status']
                    db.session.commit()
                    result = {'status': 200, 'body': {'status': row.status}, 'pins': len(pins)}
                elif request.get('upload'):
                    from io import BytesIO
                    response = client.post('/api/upload-proof', data={'proof': (
                        BytesIO(json.dumps(request['upload']).encode()), 'regtest-proof.json')})
                    result = {'status': response.status_code, 'body': response.get_json(), 'pins': len(pins)}
                else:
                    route = request['route']
                    assert (route.startswith('/listing/') or route.startswith('/api/v2/listings/')
                            or route == '/api/v2/pending-listings'
                            or route == '/api/v2/hsd/status' or route.startswith('/api/v2/coin/')
                            or route.startswith('/api/v2/names/'))
                    response = client.post(route, json=request['body']) if 'body' in request else client.get(route)
                    result = {'status': response.status_code, 'body': response.get_json(), 'pins': len(pins)}
                result['pendingRows'] = PendingListing.query.count()
                print(json.dumps(result), flush=True)
            except Exception as error:
                import traceback
                traceback.print_exc(file=sys.stderr)
                print(json.dumps({'failure': str(error)}), flush=True)
