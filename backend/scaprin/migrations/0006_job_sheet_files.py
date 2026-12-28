from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("scaprin", "0005_counter_auto_page_limit_counter_latitude_and_more")]

    operations = [
        migrations.AddField(
            model_name="job",
            name="sheet_files",
            field=models.JSONField(blank=True, default=list),
        ),
    ]
