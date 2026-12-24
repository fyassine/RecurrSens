"""
Tests for the patient invite PDF (services.generate_patient_pdf).

No PDF text library is installed, so content is asserted on the HTML that is
handed to WeasyPrint.
"""

import base64
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth.models import User
from django.test import TestCase
from PIL import Image
from rest_framework.test import APIClient
from weasyprint.logger import LOGGER

from patients import services
from patients.models import Center, Patient

ADDRESS_LINES = (
    'TUM Klinikum Rechts der Isar, TU München',
    'Klinik und Poliklinik für Chirurgie',
    'Ismaninger Str. 22 &middot; 81675 München',
)
AG_ALT = 'alt="Arbeitsgruppe Endokrine Chirurgie"'


class PatientPdfTest(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.patient = Patient.objects.create(patient_id='0042')

    def render_html(self, patient=None, ag_logo=None):
        """Return the HTML passed to WeasyPrint."""
        ag_logo = ag_logo or self.tmp / 'missing.png'
        with patch.object(services, '_AG_LOGO_PATH', ag_logo), patch.object(services, 'HTML') as html:
            services.generate_patient_pdf(patient or self.patient)
        return html.call_args.kwargs['string']

    def assert_address(self, html):
        footer = html[html.index('<div class="right">') :]
        lines = [line.strip() for line in footer.split('</div>')[0].split('\n')[1:]]
        self.assertEqual([line.removesuffix('<br>') for line in lines if line], list(ADDRESS_LINES))

    def test_address_lines_replace_old_wording(self):
        html = self.render_html()
        self.assert_address(html)
        self.assertNotIn('Technische Universität München', html)
        self.assertNotIn('Klinikum rechts der Isar &middot;', html)

    def test_patient_details(self):
        html = self.render_html()
        self.assertIn('0042', html)
        self.assertIn(self.patient.access_code_formatted, html)
        self.assertIn(f'{settings.APP_URL.rstrip("/")}/code', html)

    def test_no_second_logo_when_asset_missing(self):
        html = self.render_html()
        self.assertNotIn(AG_ALT, html)
        self.assertNotIn('src=""', html)
        self.assertEqual(html.count('<img'), 2)  # clinic logo and QR code

    def test_second_logo_embedded_when_asset_exists(self):
        logo = self.tmp / 'ag.png'
        Image.new('RGB', (4, 2), 'grey').save(logo)
        html = self.render_html(ag_logo=logo)
        data_uri = f'data:image/png;base64,{base64.b64encode(logo.read_bytes()).decode()}'
        self.assertIn(f'src="{data_uri}" {AG_ALT}', html)
        self.assertEqual(html.count('<img'), 3)

    def test_address_for_other_center_and_without_center(self):
        other = Patient.objects.create(patient_id='0043', center=Center.objects.create(name='Anderes Zentrum'))
        self.assertIsNone(self.patient.center)
        for patient in (self.patient, other):
            self.assert_address(self.render_html(patient))

    def test_links_open_patient_page_and_code_page(self):
        html = self.render_html()
        self.assertIn(f'<a href="{settings.APP_URL}/p/{self.patient.id}"><img class="qr-code"', html)
        self.assertIn(f'href="{settings.APP_URL.rstrip("/")}/code"', html)
        self.assertIn('src="data:image/svg+xml;base64,', html)

    def test_real_render(self):
        # A missing font or image is only logged. The CI runner lacks HarfBuzz-Subset
        # (the Docker image has it); WeasyPrint then falls back to fontTools.
        with patch.object(LOGGER, 'warning') as warning, patch.object(LOGGER, 'error') as error:
            pdf = services.generate_patient_pdf(self.patient)
        logged = [str(call.args[0]) for call in warning.call_args_list + error.call_args_list]
        self.assertEqual([msg for msg in logged if 'HarfBuzz-Subset' not in msg], [])
        self.assertTrue(pdf.startswith(b'%PDF'))

    def test_real_render_is_one_tagged_page_with_bundled_fonts(self):
        with patch.object(services, 'HTML', wraps=services.HTML) as html:
            services.generate_patient_pdf(self.patient)
        document = services.HTML(**html.call_args.kwargs).render()
        self.assertEqual(len(document.pages), 1)
        pdf = document.write_pdf(pdf_variant='pdf/ua-1', uncompressed_pdf=True)
        self.assertIn(b'/StructTreeRoot', pdf)
        self.assertEqual(pdf.count(b'/S /Figure'), 2 + services._AG_LOGO_PATH.is_file())
        self.assertIn(b'/Alt', pdf)
        self.assertNotIn(b'/F 2\n', pdf)  # link annotations must not be flagged hidden
        self.assertIn(b'Inter', pdf)
        self.assertNotIn(b'DejaVu', pdf)

    def test_endpoint_returns_pdf_for_admin(self):
        client = APIClient()
        client.force_authenticate(User.objects.create_superuser(username='pdfadmin'))
        response = client.get(f'/api/patients/{self.patient.id}/pdf/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/pdf')
        self.assertTrue(response.content.startswith(b'%PDF'))
